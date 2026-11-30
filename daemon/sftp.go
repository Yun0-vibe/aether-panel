package main

// SFTP subsystem (Wings-style): an SSH server on each node, one login per
// server. Username is the server id, password is the node token; every
// session is rooted at that server's own directory and shares the path
// guards of the HTTP file API.

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/subtle"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

const (
	sftpDefaultPort  = "2022"
	sftpHiddenPrefix = ".aether" // same mask as the HTTP file list
)

// sftpPortEnv returns the configured SFTP port ("0" disables the listener).
func sftpPortEnv() string {
	if p := os.Getenv("AETHER_SFTP_PORT"); p != "" {
		return p
	}
	return sftpDefaultPort
}

// ---- per-connection filesystem handlers ----

// sftpFS serves one server's directory through the resolve() guard from the
// HTTP file API, so SFTP and the web file manager share the same rules.
type sftpFS struct {
	root string
}

func (fs *sftpFS) clean(p string) (string, error) {
	return resolve(fs.root, p)
}

// Fileread opens a file for reading (method: Get).
func (fs *sftpFS) Fileread(r *sftp.Request) (io.ReaderAt, error) {
	full, err := fs.clean(r.Filepath)
	if err != nil {
		return nil, err
	}
	return os.Open(full)
}

// Filewrite opens (or creates) a file for writing (methods: Put, Open).
func (fs *sftpFS) Filewrite(r *sftp.Request) (io.WriterAt, error) {
	full, err := fs.clean(r.Filepath)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		return nil, err
	}
	// O_APPEND and io.WriterAt conflict; client-supplied offsets place writes.
	return os.OpenFile(full, osOpenFlags(r), 0o644)
}

func osOpenFlags(r *sftp.Request) int {
	p := r.Pflags()
	out := os.O_RDONLY
	switch {
	case p.Read && p.Write:
		out = os.O_RDWR
	case p.Write, p.Append:
		out = os.O_WRONLY
	}
	if p.Creat {
		out |= os.O_CREATE
	}
	if p.Trunc && !p.Append {
		out |= os.O_TRUNC
	}
	if p.Excl {
		out |= os.O_EXCL
	}
	return out
}

// Filecmd runs attribute and namespace commands: Setstat, Rename, Mkdir,
// Rmdir, Remove — plus Link/Symlink, which are refused so nothing inside a
// server directory can alias paths outside it.
func (fs *sftpFS) Filecmd(r *sftp.Request) error {
	switch r.Method {
	case "Setstat":
		full, err := fs.clean(r.Filepath)
		if err != nil {
			return err
		}
		attrs, flags := r.Attributes(), r.AttrFlags()
		if flags.UidGid {
			return errors.New("sftp: chown is not allowed")
		}
		if flags.Size {
			if err := os.Truncate(full, int64(attrs.Size)); err != nil {
				return err
			}
		}
		if flags.Permissions {
			if err := os.Chmod(full, os.FileMode(attrs.Mode).Perm()); err != nil {
				return err
			}
		}
		if flags.Acmodtime {
			at, mt := time.Unix(int64(attrs.Atime), 0), time.Unix(int64(attrs.Mtime), 0)
			if err := os.Chtimes(full, at, mt); err != nil {
				return err
			}
		}
		return nil

	case "Rename", "PosixRename":
		from, err := fs.clean(r.Filepath)
		if err != nil {
			return err
		}
		to, err := fs.clean(r.Target)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
			return err
		}
		return os.Rename(from, to)

	case "Mkdir":
		full, err := fs.clean(r.Filepath)
		if err != nil {
			return err
		}
		return os.MkdirAll(full, 0o755)

	case "Rmdir":
		full, err := fs.clean(r.Filepath)
		if err != nil {
			return err
		}
		if full == fs.root {
			return errors.New("refusing to delete server root")
		}
		return os.Remove(full) // fails on non-empty, on purpose

	case "Remove":
		full, err := fs.clean(r.Filepath)
		if err != nil {
			return err
		}
		if full == fs.root {
			return errors.New("refusing to delete server root")
		}
		return os.RemoveAll(full) // same semantics as the HTTP delete action

	case "Link", "Symlink":
		return errors.New("sftp: links are not allowed")
	}
	return fmt.Errorf("sftp: unsupported command: %s", r.Method)
}

// Filelist backs List and Stat (single-entry lister for the stat family).
func (fs *sftpFS) Filelist(r *sftp.Request) (sftp.ListerAt, error) {
	full, err := fs.clean(r.Filepath)
	if err != nil {
		return nil, err
	}
	switch r.Method {
	case "List":
		entries, err := os.ReadDir(full)
		if err != nil {
			return nil, err
		}
		infos := make([]os.FileInfo, 0, len(entries))
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), sftpHiddenPrefix) {
				continue
			}
			info, err := e.Info()
			if err != nil {
				continue
			}
			infos = append(infos, info)
		}
		return &dirLister{infos: infos}, nil

	case "Stat":
		info, err := os.Stat(full)
		if err != nil {
			return nil, err
		}
		return &dirLister{infos: []os.FileInfo{info}}, nil
	}
	return nil, fmt.Errorf("sftp: unsupported list method: %s", r.Method)
}

// Lstat stats without following symlinks (LstatFileLister).
func (fs *sftpFS) Lstat(r *sftp.Request) (sftp.ListerAt, error) {
	full, err := fs.clean(r.Filepath)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(full)
	if err != nil {
		return nil, err
	}
	return &dirLister{infos: []os.FileInfo{info}}, nil
}

// Readlink resolves a symlink target (ReadlinkFileLister).
func (fs *sftpFS) Readlink(path string) (string, error) {
	full, err := fs.clean(path)
	if err != nil {
		return "", err
	}
	return os.Readlink(full)
}

// dirLister satisfies sftp.ListerAt over a materialized entry slice.
type dirLister struct {
	infos []os.FileInfo
}

func (d *dirLister) ListAt(ls []os.FileInfo, off int64) (int, error) {
	if off >= int64(len(d.infos)) {
		return 0, io.EOF
	}
	return copy(ls, d.infos[off:]), nil
}

// ---- ssh transport ----

// authLimiter is a fixed-window limiter on failed SFTP logins per source
// address — same spirit as the panel's auth limiter.
type authLimiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	wins   map[string]*failWindow
}

type failWindow struct {
	start time.Time
	count int
}

func newAuthLimiter(max int, window time.Duration) *authLimiter {
	return &authLimiter{max: max, window: window, wins: map[string]*failWindow{}}
}

func (l *authLimiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.wins[key]
	if w == nil || time.Since(w.start) > l.window {
		return true
	}
	return w.count < l.max
}

func (l *authLimiter) fail(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.wins[key]
	now := time.Now()
	if w == nil || now.Sub(w.start) > l.window {
		l.wins[key] = &failWindow{start: now, count: 1}
		return
	}
	w.count++
}

func (l *authLimiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.wins, key)
}

// loadOrMakeHostKey reads the persisted SSH host key, generating one on
// first boot so the node's fingerprint survives restarts.
func loadOrMakeHostKey(path string) (ssh.Signer, error) {
	if data, err := os.ReadFile(path); err == nil {
		raw, err := ssh.ParseRawPrivateKey(data)
		if err != nil {
			return nil, fmt.Errorf("parsing %s: %w", path, err)
		}
		return ssh.NewSignerFromKey(raw)
	}
	hostDir := filepath.Dir(path)
	if err := os.MkdirAll(hostDir, 0o700); err != nil {
		return nil, err
	}
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	block, err := ssh.MarshalPrivateKey(priv, "aether sftp host key")
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, pem.EncodeToMemory(block), 0o600); err != nil {
		return nil, err
	}
	log.Printf("aether sftp generated host key at %s", path)
	return ssh.NewSignerFromKey(priv)
}

// runSFTP serves the SFTP endpoint; call it in a goroutine — a failing
// listener only costs SFTP, the HTTP API keeps running.
func runSFTP(api *daemonAPI, port string) error {
	if port == "0" || strings.EqualFold(port, "none") || strings.EqualFold(port, "disabled") {
		log.Println("aether sftp disabled (AETHER_SFTP_PORT=0)")
		return nil
	}
	signer, err := loadOrMakeHostKey(filepath.Join(resolveConfigDir(), "aether", "sftp_hostkey"))
	if err != nil {
		return err
	}
	limiter := newAuthLimiter(10, time.Minute)
	config := &ssh.ServerConfig{
		ServerVersion: "SSH-2.0-AetherDaemon",
		PasswordCallback: func(meta ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
			addr := meta.RemoteAddr().String()
			if !ipAllowed(addr) {
				return nil, fmt.Errorf("authentication failed")
			}
			if !limiter.allow(addr) {
				return nil, fmt.Errorf("authentication failed")
			}
			_, known := api.store.get(meta.User())
			authorized := known && subtle.ConstantTimeCompare(password, []byte(api.token)) == 1
			if !authorized {
				claims, ok := verifyScopedToken(string(password))
				authorized = ok && scopeAllows(claims.Scopes, "sftp") &&
					(claims.Server == "" || claims.Server == meta.User())
			}
			if !authorized {
				limiter.fail(addr)
				return nil, fmt.Errorf("authentication failed")
			}
			limiter.reset(addr)
			log.Printf("sftp: login for server %s from %s", meta.User(), addr)
			return &ssh.Permissions{}, nil
		},
	}
	config.AddHostKey(signer)

	listener, err := net.Listen("tcp", ":"+port)
	if err != nil {
		return err
	}
	log.Printf("aether sftp listening on :%s (user = server id, password = node token)", port)
	for {
		conn, err := listener.Accept()
		if err != nil {
			listener.Close()
			return err
		}
		go serveSFTPConn(conn, api, config)
	}
}

func serveSFTPConn(conn net.Conn, api *daemonAPI, config *ssh.ServerConfig) {
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(30 * time.Second))
	sconn, channels, requests, err := ssh.NewServerConn(conn, config)
	if err != nil {
		return
	}
	conn.SetDeadline(time.Time{})
	defer sconn.Close()
	go ssh.DiscardRequests(requests)

	for newChannel := range channels {
		if newChannel.ChannelType() != "session" {
			newChannel.Reject(ssh.UnknownChannelType, "unsupported channel type")
			continue
		}
		channel, channelRequests, err := newChannel.Accept()
		if err != nil {
			continue
		}
		go func(in <-chan *ssh.Request) {
			for req := range in {
				ok := req.Type == "subsystem" && strings.HasSuffix(string(req.Payload), "sftp")
				req.Reply(ok, nil)
			}
		}(channelRequests)
		go api.serveSFTPChannel(sconn.User(), channel)
	}
}

// serveSFTPChannel wires an accepted session channel to an SFTP request
// server rooted at the logged-in server's directory.
func (api *daemonAPI) serveSFTPChannel(serverID string, channel ssh.Channel) {
	spec, ok := api.store.get(serverID)
	if !ok {
		channel.Close()
		return
	}
	root, err := resolve(api.serverDir(spec.ID), "")
	if err != nil {
		channel.Close()
		return
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		channel.Close()
		return
	}
	fs := &sftpFS{root: root}
	handlers := sftp.Handlers{FileGet: fs, FilePut: fs, FileCmd: fs, FileList: fs}
	rs := sftp.NewRequestServer(channel, handlers)
	defer channel.Close()
	if err := rs.Serve(); err != nil && !errors.Is(err, io.EOF) {
		log.Printf("sftp: server %s session ended: %v", spec.ID, err)
	}
}
