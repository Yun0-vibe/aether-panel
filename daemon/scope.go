package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"
	"time"

	"golang.org/x/crypto/scrypt"
)

// Scoped daemon tokens are HMAC-signed by the panel with AETHER_SECRET. They
// replace the all-powerful node token for day-to-day API and SFTP access. The
// static node token remains accepted as a legacy bootstrap credential.
type scopedClaims struct {
	Node   string   `json:"n"`
	Scopes []string `json:"s"`
	Exp    int64    `json:"e"`
	Server string   `json:"r,omitempty"`
}

func scopedSecret() []byte {
	secret := os.Getenv("AETHER_SCOPED_SECRET")
	if secret == "" {
		secret = os.Getenv("AETHER_SECRET")
	}
	if secret == "" {
		return nil
	}
	// Match the panel's scrypt-derived TOKEN_KEY (same salt/params).
	key, err := scrypt.Key([]byte(secret), []byte("aether-node-token"), 16384, 8, 1, 32)
	if err != nil {
		return nil
	}
	return key
}

func verifyScopedToken(token string) (scopedClaims, bool) {
	var claims scopedClaims
	secret := scopedSecret()
	if len(secret) == 0 {
		return claims, false
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != "as1" {
		return claims, false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return claims, false
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if !hmac.Equal(mac.Sum(nil), sig) {
		return claims, false
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || json.Unmarshal(payload, &claims) != nil {
		return claims, false
	}
	if claims.Exp <= time.Now().UnixMilli() {
		return claims, false
	}
	if nodeID := os.Getenv("AETHER_NODE_ID"); nodeID != "" && claims.Node != "" && claims.Node != nodeID {
		return claims, false
	}
	return claims, true
}

func scopeAllows(scopes []string, required string) bool {
	if required == "" {
		return true
	}
	for _, s := range scopes {
		if s == "*" || s == required {
			return true
		}
	}
	return false
}

// requiredScope maps a daemon request to the narrowest scope that can serve it.
func requiredScope(path, method string) string {
	switch {
	case strings.HasPrefix(path, "/v1/files/"):
		if method == "GET" {
			return "files:read"
		}
		return "files:write"
	case strings.HasPrefix(path, "/v1/backups/"):
		if method == "GET" {
			return "backups:read"
		}
		return "backups:write"
	case strings.HasPrefix(path, "/v1/ws/"):
		return "console"
	case strings.HasPrefix(path, "/v1/servers/") && strings.HasSuffix(path, "/databases"):
		return "databases"
	case strings.HasPrefix(path, "/v1/servers/") && (strings.HasSuffix(path, "/export") || strings.HasSuffix(path, "/import")):
		return "transfer"
	case strings.HasPrefix(path, "/v1/servers/") && method == "GET":
		return "read"
	case strings.HasPrefix(path, "/v1/server"):
		return "write"
	case strings.HasPrefix(path, "/v1/node/"):
		return "read"
	}
	return "read"
}
