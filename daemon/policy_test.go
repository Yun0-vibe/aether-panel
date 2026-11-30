package main

import "testing"

func TestSafeServerID(t *testing.T) {
	for _, id := range []string{"srv-123", "abc_DEF.01", "a"} {
		if !safeServerID(id) {
			t.Fatalf("expected %q to be accepted", id)
		}
	}
	for _, id := range []string{"", ".", "..", "../etc", "a/b", "a b", "a:b"} {
		if safeServerID(id) {
			t.Fatalf("expected %q to be rejected", id)
		}
	}
}

func TestUntarMemberName(t *testing.T) {
	cases := map[string]string{
		"./world/level.dat": "world/level.dat",
		"/abs/path.txt":     "abs/path.txt",
		"a/b/c.txt":         "a/b/c.txt",
	}
	for in, want := range cases {
		got, err := untarMemberName(in)
		if err != nil {
			t.Fatalf("untarMemberName(%q): %v", in, err)
		}
		if got != want {
			t.Fatalf("untarMemberName(%q) = %q, want %q", in, got, want)
		}
	}
	for _, in := range []string{"../escape", "a/../../b", "..\\windows"} {
		if _, err := untarMemberName(in); err == nil {
			t.Fatalf("expected %q to be rejected", in)
		}
	}
}

func TestIPAllowed(t *testing.T) {
	t.Setenv("AETHER_ALLOWED_IPS", "")
	if !ipAllowed("203.0.113.5:1234") {
		t.Fatal("empty allowlist should permit all clients")
	}
	t.Setenv("AETHER_ALLOWED_IPS", "10.0.0.0/8, 192.168.1.5")
	if !ipAllowed("10.2.3.4:5555") {
		t.Fatal("CIDR match failed")
	}
	if !ipAllowed("192.168.1.5:22") {
		t.Fatal("exact IP match failed")
	}
	if ipAllowed("8.8.8.8:22") {
		t.Fatal("unlisted IP should be denied")
	}
}

func TestScopeMapping(t *testing.T) {
	if got := requiredScope("/v1/files/srv/a", "GET"); got != "files:read" {
		t.Fatalf("files GET scope = %q", got)
	}
	if got := requiredScope("/v1/files/srv/a", "POST"); got != "files:write" {
		t.Fatalf("files POST scope = %q", got)
	}
	if got := requiredScope("/v1/ws/srv", "GET"); got != "console" {
		t.Fatalf("ws scope = %q", got)
	}
	if !scopeAllows([]string{"files:read"}, "files:read") || scopeAllows([]string{"read"}, "files:write") {
		t.Fatal("scopeAllows returned an unexpected result")
	}
}

func TestSpecConfigHashChanges(t *testing.T) {
	base := ServerSpec{ID: "s", Image: "alpine:3", Env: map[string]string{"A": "1"}}
	changed := base
	changed.Image = "alpine:3.20"
	if specConfigHash(base) == specConfigHash(changed) {
		t.Fatal("hash must change when the image changes")
	}
	resources := base
	resources.MemoryMB = 4096
	if specConfigHash(base) != specConfigHash(resources) {
		t.Fatal("resource limits are updated live and must not force a recreate")
	}
	network := base
	network.NetworkMode = "host"
	if specConfigHash(base) == specConfigHash(network) {
		t.Fatal("hash must change when the network mode changes")
	}
}
