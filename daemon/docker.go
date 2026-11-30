package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/client"
	"github.com/docker/docker/pkg/stdcopy"
	"github.com/docker/go-connections/nat"
)

func newDocker() (*client.Client, error) {
	cli, err := client.NewClientWithOpts(client.FromEnv, client.WithAPIVersionNegotiation())
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := cli.Ping(ctx); err != nil {
		// Still return the client: the daemon can boot and report errors
		// per-request even before/while Docker is starting.
		fmt.Fprintf(os.Stderr, "warning: docker ping failed: %v\n", err)
	}
	return cli, nil
}

const containerPrefix = "aether-"

func containerName(id string) string { return containerPrefix + id }

// specConfigHash fingerprints everything that requires a new container.
// Resource limits are handled separately with a live Docker update, so a
// memory/CPU change does not needlessly recreate a running game server.
func specConfigHash(spec ServerSpec) string {
	fingerprint := struct {
		Image       string
		Env         map[string]string
		Ports       []PortSpec
		HostPort    int
		Command     string
		NetworkMode string
	}{spec.Image, spec.Env, spec.Ports, spec.HostPort, spec.Command, spec.NetworkMode}
	raw, _ := json.Marshal(fingerprint)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// ensureContainer creates the container for a spec (idempotent). If the panel
// changed the image/env/ports/command/network, the container is recreated;
// memory/CPU changes are applied live. Persistent files live in /data and are
// untouched by a recreate.
func (api *daemonAPI) ensureContainer(ctx context.Context, spec ServerSpec) error {
	name := containerName(spec.ID)
	inspect, err := api.docker.ContainerInspect(ctx, name)
	if err == nil {
		hash := specConfigHash(spec)
		if inspect.Config == nil || inspect.Config.Labels["aether.spec-hash"] != hash {
			// Config drift: stop, replace, and keep the bind-mounted /data.
			if inspect.State != nil && inspect.State.Running {
				_ = api.docker.ContainerStop(ctx, name, container.StopOptions{Timeout: new(int)})
			}
			api.hubs.stop(spec.ID)
			if err := api.docker.ContainerRemove(ctx, name, container.RemoveOptions{Force: true}); err != nil {
				return err
			}
			return api.createContainer(ctx, spec)
		}

		// Resource-only drift: apply without restarting the container.
		wantMem := int64(0)
		if spec.MemoryMB > 0 {
			wantMem = int64(spec.MemoryMB) * 1024 * 1024
		}
		wantCPU := int64(0)
		if spec.CPUs > 0 {
			wantCPU = int64(spec.CPUs * 1e9)
		}
		if inspect.HostConfig == nil || inspect.HostConfig.Memory != wantMem || inspect.HostConfig.NanoCPUs != wantCPU {
			if _, err := api.docker.ContainerUpdate(ctx, name, container.UpdateConfig{
				Memory:   wantMem,
				NanoCPUs: wantCPU,
			}); err != nil {
				return fmt.Errorf("resource update failed: %w", err)
			}
		}
		return nil
	}
	if !client.IsErrNotFound(err) {
		return err
	}
	return api.createContainer(ctx, spec)
}

func (api *daemonAPI) createContainer(ctx context.Context, spec ServerSpec) error {
	name := containerName(spec.ID)
	// Pull the image first so failures are reported as clear errors.
	reader, err := api.docker.ImagePull(ctx, spec.Image, image.PullOptions{})
	if err != nil {
		return fmt.Errorf("image pull failed: %w", err)
	}
	io.Copy(io.Discard, reader)
	reader.Close()

	env := make([]string, 0, len(spec.Env))
	for k, v := range spec.Env {
		env = append(env, k+"="+v)
	}

	cfg := &container.Config{
		Image:        spec.Image,
		Env:          env,
		AttachStdin:  true,
		AttachStdout: true,
		AttachStderr: true,
		Tty:          false,
		OpenStdin:    true,
		Labels:       map[string]string{"aether.spec-hash": specConfigHash(spec)},
	}
	if spec.Command != "" {
		cfg.Cmd = []string{"/bin/sh", "-c", spec.Command}
	}
	ports := effectivePorts(spec)

	network := "bridge"
	if spec.NetworkMode != "" {
		network = spec.NetworkMode
	}
	hostCfg := &container.HostConfig{
		NetworkMode: container.NetworkMode(network),
		RestartPolicy: container.RestartPolicy{
			Name: container.RestartPolicyDisabled,
		},
		PortBindings: nat.PortMap{},
		SecurityOpt:  []string{"no-new-privileges:true"},
	}
	// Host networking publishes ports directly; explicit bindings do not apply.
	if network != "host" {
		if cfg.ExposedPorts == nil {
			cfg.ExposedPorts = nat.PortSet{}
		}
		for _, ps := range ports {
			p := nat.Port(fmt.Sprintf("%d/%s", ps.Port, ps.Protocol))
			cfg.ExposedPorts[p] = struct{}{}
			hostCfg.PortBindings[p] = []nat.PortBinding{{HostIP: "0.0.0.0", HostPort: fmt.Sprint(ps.Port)}}
		}
	}
	// Persistent world/config storage mounted at /data inside the container.
	serverDir := api.serverDir(spec.ID)
	if err := os.MkdirAll(serverDir, 0o755); err != nil {
		return err
	}
	hostCfg.Binds = []string{serverDir + ":/data"}
	if spec.MemoryMB > 0 {
		hostCfg.Memory = int64(spec.MemoryMB) * 1024 * 1024
	}
	if spec.CPUs > 0 {
		hostCfg.NanoCPUs = int64(spec.CPUs * 1e9)
	}

	created, err := api.docker.ContainerCreate(ctx, cfg, hostCfg, nil, nil, name)
	if err != nil {
		return fmt.Errorf("container create failed: %w", err)
	}
	log.Printf("created container %s for server %s", created.ID[:12], spec.ID)
	return nil
}

// effectivePorts resolves the explicit port list; falls back to the classic
// single SERVER_PORT/tcp behavior for specs created before egg presets.
func effectivePorts(spec ServerSpec) []PortSpec {
	if len(spec.Ports) > 0 {
		return spec.Ports
	}
	if sp := spec.Env["SERVER_PORT"]; sp != "" && spec.HostPort > 0 {
		n, _ := strconv.Atoi(sp)
		if n > 0 && n <= 65535 {
			return []PortSpec{{Port: n, Protocol: "tcp"}}
		}
	}
	return nil
}

// power applies start/stop/restart/kill and returns the resulting state.
func (api *daemonAPI) power(ctx context.Context, id, action string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()

	spec, ok := api.store.get(id)
	if !ok {
		return "", fmt.Errorf("server not registered: %s", id)
	}

	switch action {
	case "start", "restart":
		// Pterodactyl-style first boot: install initial files once, then detect
		// the startup command before creating the game container.
		if spec.InstallScript != "" || (spec.Command == "" && spec.StartupDetect != "") {
			prepared, err := api.prepareFirstStart(ctx, spec)
			if err != nil {
				return "", err
			}
			spec = prepared
		}
		// Make sure the container exists so a plain "start" after daemon
		// restarts (or after a failed create) still works.
		if err := api.ensureContainer(ctx, spec); err != nil {
			return "", err
		}
		if action == "restart" {
			stopCtx, stopCancel := context.WithTimeout(ctx, 45*time.Second)
			_ = api.docker.ContainerStop(stopCtx, containerName(id), container.StopOptions{Timeout: new(int)})
			stopCancel()
		}
		if err := api.docker.ContainerStart(ctx, containerName(id), container.StartOptions{}); err != nil {
			return "", fmt.Errorf("container %s start failed: %w", id, err)
		}
		api.hubs.attachLoop(api.docker, id)
		return "running", nil

	case "stop":
		timeout := 30
		_ = api.docker.ContainerStop(ctx, containerName(id), container.StopOptions{Timeout: &timeout})
		return "stopped", nil

	case "kill":
		_ = api.docker.ContainerKill(ctx, containerName(id), "")
		return "stopped", nil

	default:
		return "", fmt.Errorf("unknown action %q", action)
	}
}

// status returns ("running"|"exited"|docker state, error).
func (api *daemonAPI) status(ctx context.Context, id string) (string, error) {
	inspect, err := api.docker.ContainerInspect(ctx, containerName(id))
	if client.IsErrNotFound(err) {
		return "not_created", nil
	}
	if err != nil {
		return "", err
	}
	if inspect.State != nil && inspect.State.Running {
		return "running", nil
	}
	if inspect.State == nil {
		return "unknown", nil
	}
	switch inspect.State.Status {
	case "created", "paused", "restarting", "removing", "dead":
		return inspect.State.Status, nil
	default:
		return "stopped", nil
	}
}

// lastLines replays recent console output for websocket subscribers.
func (api *daemonAPI) lastLines(ctx context.Context, id string) (string, error) {
	readCloser, err := api.docker.ContainerLogs(ctx, containerName(id), container.LogsOptions{
		ShowStdout: true,
		ShowStderr: true,
		Tail:       "200",
	})
	if err != nil {
		if client.IsErrNotFound(err) {
			return "", nil
		}
		return "", err
	}
	defer readCloser.Close()

	var sb strings.Builder
	out, err2 := stdcopy.StdCopy(&sb, &sb, readCloser)
	if out == 0 && err2 != nil {
		// If the container uses a TTY, logs are raw text without the stdcopy
		// mux header; fall back to a raw copy on a fresh read.
		readCloser2, err3 := api.docker.ContainerLogs(ctx, containerName(id), container.LogsOptions{
			ShowStdout: true, ShowStderr: true, Tail: "200",
		})
		if err3 != nil {
			if client.IsErrNotFound(err3) {
				return "", nil
			}
			return "", err3
		}
		defer readCloser2.Close()
		raw, _ := io.ReadAll(readCloser2)
		return string(raw), nil
	}
	return sb.String(), nil
}

// containerStatsSnapshot is a flattened, frontend-friendly view of one
// docker stats sample.
type containerStatsSnapshot struct {
	Running    bool    `json:"running"`
	CPUPercent float64 `json:"cpuPercent"`
	MemUsedMB  float64 `json:"memUsedMB"`
	MemLimitMB float64 `json:"memLimitMB"`
	Pids       int     `json:"pids"`
}

// statsSnapshot returns a single (non-streaming) stats sample for a server's
// container. Stopped containers report zeros with running=false.
func (api *daemonAPI) statsSnapshot(ctx context.Context, id string) (containerStatsSnapshot, error) {
	var out containerStatsSnapshot
	res, err := api.docker.ContainerStats(ctx, containerName(id), false)
	if client.IsErrNotFound(err) {
		return out, nil // container not created yet
	}
	if err != nil {
		return out, err
	}
	defer res.Body.Close()

	var st container.Stats
	if err := json.NewDecoder(res.Body).Decode(&st); err != nil {
		return out, err
	}

	out.Running = st.CPUStats.SystemUsage > 0
	cpuDelta := float64(st.CPUStats.CPUUsage.TotalUsage) - float64(st.PreCPUStats.CPUUsage.TotalUsage)
	sysDelta := float64(st.CPUStats.SystemUsage) - float64(st.PreCPUStats.SystemUsage)
	online := st.CPUStats.OnlineCPUs
	if online == 0 {
		online = uint32(len(st.CPUStats.CPUUsage.PercpuUsage))
		if online == 0 {
			online = 1
		}
	}
	if sysDelta > 0 && cpuDelta > 0 {
		out.CPUPercent = cpuDelta / sysDelta * float64(online) * 100
	}
	out.MemUsedMB = float64(st.MemoryStats.Usage) / 1024 / 1024
	out.MemLimitMB = float64(st.MemoryStats.Limit) / 1024 / 1024
	out.Pids = int(st.PidsStats.Current)
	return out, nil
}
