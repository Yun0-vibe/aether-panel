package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/pkg/stdcopy"
)

var dbIdentifier = regexp.MustCompile(`^[A-Za-z0-9_]{1,48}$`)

// provisionDatabase creates or removes a MySQL database/user or a Redis ACL
// user inside an operator-configured engine container. Credentials are always
// stored by the panel; this endpoint just applies them to the engine.
func (api *daemonAPI) provisionDatabase(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !safeServerID(id) {
		writeErr(w, fmt.Errorf("invalid server id"), http.StatusBadRequest)
		return
	}
	if _, ok := api.store.get(id); !ok {
		writeErr(w, fmt.Errorf("server not registered: %s", id), http.StatusNotFound)
		return
	}
	var body struct {
		Type      string `json:"type"`
		Name      string `json:"name"`
		Username  string `json:"username"`
		Password  string `json:"password"`
		Action    string `json:"action"`
		Container string `json:"container"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, err, http.StatusBadRequest)
		return
	}
	if body.Type != "mysql" && body.Type != "redis" {
		writeErr(w, fmt.Errorf("type must be mysql or redis"), http.StatusBadRequest)
		return
	}
	if body.Action != "create" && body.Action != "delete" {
		writeErr(w, fmt.Errorf("action must be create or delete"), http.StatusBadRequest)
		return
	}
	if !dbIdentifier.MatchString(body.Username) {
		writeErr(w, fmt.Errorf("invalid username"), http.StatusBadRequest)
		return
	}

	var target, rootPass string
	var cmd []string
	switch body.Type {
	case "mysql":
		if body.Action == "create" && (!dbIdentifier.MatchString(body.Name) || !dbIdentifier.MatchString(body.Password)) {
			writeErr(w, fmt.Errorf("invalid database name or password"), http.StatusBadRequest)
			return
		}
		target = os.Getenv("AETHER_DB_MYSQL_CONTAINER")
		rootPass = os.Getenv("AETHER_DB_MYSQL_ROOT_PASSWORD")
		if body.Action == "create" {
			sql := fmt.Sprintf(
				"CREATE DATABASE IF NOT EXISTS `%s`; CREATE USER IF NOT EXISTS '%s'@'%%' IDENTIFIED BY '%s'; GRANT ALL PRIVILEGES ON `%s`.* TO '%s'@'%%'; FLUSH PRIVILEGES;",
				body.Name, body.Username, body.Password, body.Name, body.Username,
			)
			cmd = []string{"mysql", "-uroot", "-p" + rootPass, "-e", sql}
		} else {
			sql := fmt.Sprintf("DROP DATABASE IF EXISTS `%s`; DROP USER IF EXISTS '%s'@'%%'; FLUSH PRIVILEGES;", body.Name, body.Username)
			cmd = []string{"mysql", "-uroot", "-p" + rootPass, "-e", sql}
		}
	case "redis":
		target = os.Getenv("AETHER_DB_REDIS_CONTAINER")
		rootPass = os.Getenv("AETHER_DB_REDIS_PASSWORD")
		if body.Action == "create" {
			if !dbIdentifier.MatchString(body.Password) {
				writeErr(w, fmt.Errorf("invalid password"), http.StatusBadRequest)
				return
			}
			cmd = []string{"redis-cli"}
			if rootPass != "" {
				cmd = append(cmd, "-a", rootPass, "--no-auth-warning")
			}
			cmd = append(cmd, "ACL", "SETUSER", body.Username, "on", ">"+body.Password, "~*", "+@all")
		} else {
			cmd = []string{"redis-cli"}
			if rootPass != "" {
				cmd = append(cmd, "-a", rootPass, "--no-auth-warning")
			}
			cmd = append(cmd, "ACL", "DELUSER", body.Username)
		}
	}
	if body.Container != "" {
		target = body.Container // per-database engine overrides node-wide default
	}
	if target == "" {
		writeErr(w, fmt.Errorf("%s engine container is not configured on this node", body.Type), http.StatusNotImplemented)
		return
	}
	if api.docker == nil {
		writeErr(w, fmt.Errorf("docker unavailable"), http.StatusServiceUnavailable)
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	exec, err := api.docker.ContainerExecCreate(ctx, target, container.ExecOptions{
		Cmd:          cmd,
		AttachStdout: true,
		AttachStderr: true,
	})
	if err != nil {
		writeErr(w, fmt.Errorf("engine exec failed: %w", err), http.StatusBadGateway)
		return
	}
	attached, err := api.docker.ContainerExecAttach(ctx, exec.ID, container.ExecAttachOptions{})
	if err != nil {
		writeErr(w, err, http.StatusBadGateway)
		return
	}
	var stdout, stderr bytes.Buffer
	raw, _ := io.ReadAll(io.LimitReader(attached.Reader, 32<<10))
	attached.Close()
	_, _ = stdcopy.StdCopy(&stdout, &stderr, bytes.NewReader(raw))
	info, err := api.docker.ContainerExecInspect(ctx, exec.ID)
	if err != nil {
		writeErr(w, err, http.StatusInternalServerError)
		return
	}
	if info.ExitCode != 0 {
		msg := strings.TrimSpace(stdout.String() + "\n" + stderr.String())
		writeErr(w, fmt.Errorf("engine rejected request (exit %d): %s", info.ExitCode, msg), http.StatusBadGateway)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"provisioned": body.Type,
		"action":      body.Action,
		"target":      id,
	})
}
