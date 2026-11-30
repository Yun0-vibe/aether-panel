package main

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/docker/docker/api/types/container"
)

// safeServerID keeps a path parameter from escaping the data directory.
func safeServerID(id string) bool {
	if id == "" || id == "." || id == ".." {
		return false
	}
	for _, r := range id {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case r == '-', r == '_', r == '.':
		default:
			return false
		}
	}
	return true
}

// serverExport streams the server's data directory as a tar.gz archive.
// Used by the panel to move a server between nodes.
func (api *daemonAPI) serverExport(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !safeServerID(id) {
		writeErr(w, fmt.Errorf("invalid server id"), http.StatusBadRequest)
		return
	}
	if _, ok := api.store.get(id); !ok {
		writeErr(w, fmt.Errorf("server not registered: %s", id), http.StatusNotFound)
		return
	}
	root := api.serverDir(id)
	if err := os.MkdirAll(root, 0o755); err != nil {
		writeErr(w, err, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", id+"-data.tar.gz"))
	if err := streamTarDir(w, root); err != nil {
		// Headers are already sent; the client sees a truncated archive and
		// aborts the transfer.
		return
	}
}

// serverImport replaces the server's data directory with the uploaded tar.gz.
// The container is stopped first so nothing writes during extraction.
func (api *daemonAPI) serverImport(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !safeServerID(id) {
		writeErr(w, fmt.Errorf("invalid server id"), http.StatusBadRequest)
		return
	}
	spec, ok := api.store.get(id)
	if !ok {
		writeErr(w, fmt.Errorf("server not registered: %s", id), http.StatusNotFound)
		return
	}

	if api.docker != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		_ = api.docker.ContainerStop(ctx, containerName(id), container.StopOptions{Timeout: new(int)})
	}

	const maxImport = 16 << 30 // 16 GiB compressed upload cap
	body := http.MaxBytesReader(w, r.Body, maxImport)
	tmp, err := os.CreateTemp("", "aether-import-*.tar.gz")
	if err != nil {
		writeErr(w, err, http.StatusInternalServerError)
		return
	}
	defer os.Remove(tmp.Name())
	n, err := io.Copy(tmp, body)
	if err != nil {
		tmp.Close()
		writeErr(w, err, http.StatusBadRequest)
		return
	}
	if err := tmp.Close(); err != nil {
		writeErr(w, err, http.StatusInternalServerError)
		return
	}

	maxBytes := int64(untarLimit)
	if spec.DiskLimitMB > 0 {
		maxBytes = int64(spec.DiskLimitMB) << 20
		if maxBytes > untarLimit {
			maxBytes = untarLimit
		}
		size, err := archiveUncompressedSize(tmp.Name())
		if err != nil {
			writeErr(w, err, http.StatusBadRequest)
			return
		}
		if size > maxBytes {
			writeErr(w, fmt.Errorf("archive exceeds the server's disk quota"), http.StatusRequestEntityTooLarge)
			return
		}
	}

	dest := api.serverDir(id)
	if err := os.RemoveAll(dest); err != nil {
		writeErr(w, err, http.StatusInternalServerError)
		return
	}
	if err := os.MkdirAll(dest, 0o755); err != nil {
		writeErr(w, err, http.StatusInternalServerError)
		return
	}
	if err := restoreTarLimit(tmp.Name(), dest, maxBytes); err != nil {
		writeErr(w, err, http.StatusBadRequest)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"imported": id, "bytes": n, "status": "stopped"})
}

// streamTarDir writes a gzip-compressed tar of root to w. It mirrors the
// file-manager tar endpoint but is rooted at the server directory.
func streamTarDir(w io.Writer, root string) error {
	gz := gzip.NewWriter(w)
	tw := tar.NewWriter(gz)
	err := filepath.Walk(root, func(path string, info os.FileInfo, werr error) error {
		if werr != nil {
			return werr
		}
		if info.Mode()&os.ModeSocket != 0 {
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		hdr, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return nil // skip exotic entries
		}
		hdr.Name = filepath.ToSlash(rel)
		hdr.Uid, hdr.Gid = 0, 0
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if info.Mode().IsRegular() {
			src, err := os.Open(path)
			if err != nil {
				return nil
			}
			_, _ = io.Copy(tw, src)
			src.Close()
		}
		return nil
	})
	if err != nil {
		return err
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return gz.Close()
}
