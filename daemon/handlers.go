package main

import (
        "context"
        "encoding/json"
        "net/http"
        "os"
        "time"

        "github.com/docker/docker/api/types/container"
)

type serverView struct {
        ServerSpec
        Status string `json:"status"`
}

func (api *daemonAPI) createServer(w http.ResponseWriter, r *http.Request) {
        var spec ServerSpec
        if err := json.NewDecoder(r.Body).Decode(&spec); err != nil || spec.ID == "" || spec.Image == "" {
                http.Error(w, "id and image are required", http.StatusBadRequest)
                return
        }
        if err := api.store.put(spec); err != nil {
                http.Error(w, err.Error(), http.StatusInternalServerError)
                return
        }
        // Pull the image and create the (stopped) container up front so the
        // panel gets image/build errors immediately, not on first start.
        ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
        defer cancel()
        if err := api.ensureContainer(ctx, spec); err != nil {
                writeJSON(w, http.StatusOK, map[string]any{"server": spec, "warning": err.Error()})
                return
        }
        writeJSON(w, http.StatusCreated, map[string]any{"server": spec})
}

func (api *daemonAPI) listServers(w http.ResponseWriter, r *http.Request) {
        specs := api.store.all()
        views := make([]serverView, 0, len(specs))
        for _, spec := range specs {
                status, _ := api.status(r.Context(), spec.ID)
                views = append(views, serverView{spec, status})
        }
        writeJSON(w, http.StatusOK, map[string]any{"servers": views})
}

func (api *daemonAPI) getServer(w http.ResponseWriter, r *http.Request) {
        id := r.PathValue("id")
        spec, ok := api.store.get(id)
        if !ok {
                http.Error(w, "not found", http.StatusNotFound)
                return
        }
        status, err := api.status(r.Context(), id)
        if err != nil {
                http.Error(w, err.Error(), http.StatusInternalServerError)
                return
        }
        writeJSON(w, http.StatusOK, map[string]any{"server": serverView{spec, status}})
}

func (api *daemonAPI) statsServer(w http.ResponseWriter, r *http.Request) {
        id := r.PathValue("id")
        if _, ok := api.store.get(id); !ok {
                http.Error(w, "not found", http.StatusNotFound)
                return
        }
        ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
        defer cancel()
        stats, err := api.statsSnapshot(ctx, id)
        if err != nil {
                http.Error(w, err.Error(), http.StatusInternalServerError)
                return
        }
        writeJSON(w, http.StatusOK, map[string]any{"stats": stats})
}

func (api *daemonAPI) powerServer(w http.ResponseWriter, r *http.Request) {
        id := r.PathValue("id")
        var body struct {
                Action string `json:"action"`
        }
        if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
                http.Error(w, "invalid body", http.StatusBadRequest)
                return
        }
        spec, ok := api.store.get(id)
        if !ok {
                http.Error(w, "not found", http.StatusNotFound)
                return
        }
        if spec.Suspended && (body.Action == "start" || body.Action == "restart") {
                http.Error(w, "server is suspended", http.StatusForbidden)
                return
        }
        status, err := api.power(r.Context(), id, body.Action)
        if err != nil {
                http.Error(w, err.Error(), http.StatusBadRequest)
                return
        }
        writeJSON(w, http.StatusOK, map[string]any{"status": status})
}

func (api *daemonAPI) deleteServer(w http.ResponseWriter, r *http.Request) {
        id := r.PathValue("id")
        if !safeServerID(id) {
                http.Error(w, "invalid server id", http.StatusBadRequest)
                return
        }
        if _, ok := api.store.get(id); !ok {
                http.Error(w, "not found", http.StatusNotFound)
                return
        }
        ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
        defer cancel()
        timeout := 5
        _ = api.docker.ContainerStop(ctx, containerName(id), container.StopOptions{Timeout: &timeout})
        _ = api.docker.ContainerRemove(ctx, containerName(id), container.RemoveOptions{Force: true})
        api.hubs.stop(id)
        if err := api.store.delete(id); err != nil {
                http.Error(w, err.Error(), http.StatusInternalServerError)
                return
        }
        // ?purge=1 also deletes the files (used after a node-to-node transfer).
        if r.URL.Query().Get("purge") == "1" {
                _ = os.RemoveAll(api.serverDir(id))
                _ = os.RemoveAll(api.backupsDir(id))
        }
        writeJSON(w, http.StatusOK, map[string]any{"deleted": id})
}

// commandServer forwards a single command into the container's stdin via the
// attach connection (same path the websocket console uses).
func (api *daemonAPI) commandServer(w http.ResponseWriter, r *http.Request) {
        id := r.PathValue("id")
        if _, ok := api.store.get(id); !ok {
                http.Error(w, "not found", http.StatusNotFound)
                return
        }
        var body struct {
                Command string `json:"command"`
        }
        if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Command == "" {
                http.Error(w, "command is required", http.StatusBadRequest)
                return
        }
        if api.docker == nil {
                http.Error(w, "docker unavailable", http.StatusServiceUnavailable)
                return
        }
        conn := api.hubs.connFor(id)
        if conn == nil {
                http.Error(w, "container is not running or console not attached", http.StatusConflict)
                return
        }
        api.writeStdin(id, []byte(body.Command+"\n"))
        writeJSON(w, http.StatusOK, map[string]any{"sent": true})
}

// rconServer executes one command over the Source RCON protocol (used by
// Minecraft and most Source-engine games) against the host-mapped RCON port.
func (api *daemonAPI) rconServer(w http.ResponseWriter, r *http.Request) {
        id := r.PathValue("id")
        if _, ok := api.store.get(id); !ok {
                http.Error(w, "not found", http.StatusNotFound)
                return
        }
        var body struct {
                Host     string `json:"host"`
                Port     int    `json:"port"`
                Password string `json:"password"`
                Command  string `json:"command"`
        }
        if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
                http.Error(w, "invalid body", http.StatusBadRequest)
                return
        }
        if body.Host == "" {
                body.Host = "127.0.0.1"
        }
        if body.Port <= 0 || body.Port > 65535 {
                http.Error(w, "invalid rcon port", http.StatusBadRequest)
                return
        }
        if body.Command == "" {
                http.Error(w, "command is required", http.StatusBadRequest)
                return
        }
        response, err := rconExec(body.Host, body.Port, body.Password, body.Command, 10*time.Second)
        if err != nil {
                http.Error(w, err.Error(), http.StatusBadGateway)
                return
        }
        writeJSON(w, http.StatusOK, map[string]any{"response": response})
}

// nodeStats reports host-level Docker facts for the admin nodes page.
func (api *daemonAPI) nodeStats(w http.ResponseWriter, r *http.Request) {
        if api.docker == nil {
                http.Error(w, "docker unavailable", http.StatusServiceUnavailable)
                return
        }
        ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
        defer cancel()
        info, err := api.docker.Info(ctx)
        if err != nil {
                http.Error(w, err.Error(), http.StatusInternalServerError)
                return
        }
        writeJSON(w, http.StatusOK, map[string]any{"stats": map[string]any{
                "containers":         info.Containers,
                "containersRunning": info.ContainersRunning,
                "containersStopped": info.ContainersStopped,
                "images":             info.Images,
                "cpuCores":           info.NCPU,
                "memTotalMB":         float64(info.MemTotal) / 1024 / 1024,
                "operatingSystem":    info.OperatingSystem,
                "dockerVersion":      info.ServerVersion,
        }})
}

// consoleWS upgrades to a websocket and pipes:
//   daemon → browser: {"t":"out","d":"<text>"} (replay + live output)
//   browser → daemon: {"t":"in","d":"<text>"}  (stdin into the container)
func (api *daemonAPI) consoleWS(w http.ResponseWriter, r *http.Request) {
        id := r.PathValue("id")
        if _, ok := api.store.get(id); !ok {
                http.Error(w, "not found", http.StatusNotFound)
                return
        }
        if api.docker == nil {
                http.Error(w, "docker unavailable", http.StatusServiceUnavailable)
                return
        }

        conn, err := upgrader.Upgrade(w, r, nil)
        if err != nil {
                return
        }
        defer conn.Close()

        h := api.hubs.hub(id)
        ch, unsubscribe := h.subscribe()
        defer unsubscribe()
        api.hubs.attachLoop(api.docker, id)

        // Replay recent output so the browser terminal isn't empty.
        ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
        replay, _ := api.lastLines(ctx, id)
        cancel()
        if replay != "" {
                if err := conn.WriteJSON(map[string]string{"t": "out", "d": replay}); err != nil {
                        return
                }
        }

        done := make(chan struct{})
        go func() { // browser → container (stdin)
                defer close(done)
                for {
                        var msg map[string]string
                        if err := conn.ReadJSON(&msg); err != nil {
                                return
                        }
                        if msg["t"] == "in" && msg["d"] != "" {
                                api.writeStdin(id, []byte(msg["d"]))
                        }
                }
        }()

        for { // container → browser (live stdout/stderr)
                select {
                case d := <-ch:
                        if err := conn.WriteJSON(map[string]string{"t": "out", "d": string(d)}); err != nil {
                                return
                        }
                case <-done:
                        return
                }
        }
}



