package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/pkg/stdcopy"
)

// suspendServer copies the panel policy onto the daemon. Suspended servers
// refuse power-on (checked in powerServer) and are stopped immediately.
func (api *daemonAPI) suspendServer(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	spec, ok := api.store.get(id)
	if !ok {
		writeErr(w, fmt.Errorf("server not registered: %s", id), http.StatusNotFound)
		return
	}
	var body struct {
		Suspended bool `json:"suspended"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, err, http.StatusBadRequest)
		return
	}
	spec.Suspended = body.Suspended
	if err := api.store.put(spec); err != nil {
		writeErr(w, err, http.StatusInternalServerError)
		return
	}
	if body.Suspended && api.docker != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		_ = api.docker.ContainerStop(ctx, containerName(id), container.StopOptions{Timeout: new(int)})
		api.hubs.stop(id)
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "suspended": body.Suspended})
}

// diskUsage reports the real size of a server's persistent directory plus the
// panel-configured quota (0 means unlimited).
func (api *daemonAPI) diskUsage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	spec, ok := api.store.get(id)
	if !ok {
		writeErr(w, fmt.Errorf("server not registered: %s", id), http.StatusNotFound)
		return
	}
	root := api.serverDir(id)
	bytesUsed, files, err := dirUsage(root)
	if err != nil {
		writeErr(w, err, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"bytes":   bytesUsed,
		"files":   files,
		"limitMB": spec.DiskLimitMB,
	})
}

func dirUsage(root string) (int64, int64, error) {
	var total, files int64
	err := filepath.Walk(root, func(path string, info os.FileInfo, werr error) error {
		if werr != nil {
			return werr
		}
		if info.Mode().IsRegular() {
			total += info.Size()
			files++
		}
		return nil
	})
	return total, files, err
}

// diskRoom returns how many more bytes may be written to a server directory.
// The second value is false when the limit has already been reached.
func (api *daemonAPI) diskRoom(id string) (int64, bool) {
	spec, ok := api.store.get(id)
	if !ok || spec.DiskLimitMB <= 0 {
		return 1 << 40, true
	}
	used, _, err := dirUsage(api.serverDir(id))
	if err != nil {
		return 0, false
	}
	limit := int64(spec.DiskLimitMB) << 20
	room := limit - used
	return room, room > 0
}

// reinstallServer runs the egg's install script in a one-shot container with
// the server directory mounted at /data. It is deliberately synchronous: the
// panel waits for the result before returning the server to the user.
func (api *daemonAPI) reinstallServer(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	spec, ok := api.store.get(id)
	if !ok {
		writeErr(w, fmt.Errorf("server not registered: %s", id), http.StatusNotFound)
		return
	}
	if api.docker == nil {
		writeErr(w, fmt.Errorf("docker unavailable"), http.StatusServiceUnavailable)
		return
	}
	if spec.InstallImage == "" || spec.InstallScript == "" {
		writeErr(w, fmt.Errorf("this egg has no install script configured"), http.StatusBadRequest)
		return
	}

	if err := os.MkdirAll(api.serverDir(id), 0o755); err != nil {
		writeErr(w, err, http.StatusInternalServerError)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()

	// Stop the game container so the install cannot race with a running world.
	_ = api.docker.ContainerStop(ctx, containerName(id), container.StopOptions{Timeout: new(int)})
	api.hubs.stop(id)

	pull, err := api.docker.ImagePull(ctx, spec.InstallImage, image.PullOptions{})
	if err != nil {
		writeErr(w, fmt.Errorf("install image pull failed: %w", err), http.StatusBadGateway)
		return
	}
	_, _ = io.Copy(io.Discard, pull)
	pull.Close()

	env := make([]string, 0, len(spec.Env))
	for k, v := range spec.Env {
		env = append(env, k+"="+v)
	}
	name := "aether-install-" + id
	_ = api.docker.ContainerRemove(ctx, name, container.RemoveOptions{Force: true})
	cfg := &container.Config{
		Image:      spec.InstallImage,
		Cmd:        []string{"/bin/sh", "-c", spec.InstallScript},
		Env:        env,
		WorkingDir: "/data",
	}
	hostCfg := &container.HostConfig{
		Binds:         []string{api.serverDir(id) + ":/data"},
		RestartPolicy: container.RestartPolicy{Name: container.RestartPolicyDisabled},
		SecurityOpt:   []string{"no-new-privileges:true"},
	}
	created, err := api.docker.ContainerCreate(ctx, cfg, hostCfg, nil, nil, name)
	if err != nil {
		writeErr(w, fmt.Errorf("install container create failed: %w", err), http.StatusInternalServerError)
		return
	}
	defer api.docker.ContainerRemove(context.Background(), created.ID, container.RemoveOptions{Force: true})

	if err := api.docker.ContainerStart(ctx, created.ID, container.StartOptions{}); err != nil {
		writeErr(w, fmt.Errorf("install container start failed: %w", err), http.StatusInternalServerError)
		return
	}
	statusCh, errCh := api.docker.ContainerWait(ctx, created.ID, container.WaitConditionNotRunning)
	var exitCode int64
	select {
	case err := <-errCh:
		writeErr(w, err, http.StatusInternalServerError)
		return
	case status := <-statusCh:
		exitCode = status.StatusCode
	case <-ctx.Done():
		writeErr(w, fmt.Errorf("install timed out"), http.StatusGatewayTimeout)
		return
	}

	logs, err := api.docker.ContainerLogs(ctx, created.ID, container.LogsOptions{
		ShowStdout: true, ShowStderr: true, Tail: "80",
	})
	var out bytes.Buffer
	if err == nil {
		var stderr bytes.Buffer
		raw, _ := io.ReadAll(io.LimitReader(logs, 128<<10))
		_, _ = stdcopy.StdCopy(&out, &stderr, bytes.NewReader(raw))
		logs.Close()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"reinstalled": id,
		"exitCode":    exitCode,
		"output":      out.String(),
		"status":      "stopped",
	})
}
