package main

import (
        "encoding/binary"
        "fmt"
        "net"
        "time"
)

// Minimal Source RCON client (the protocol Valve designed, also used by
// Minecraft's RCON). Packet layout:
//
//      [int32 length][int32 requestId][int32 type][payload][0x00 0x00]
const (
        rconTypeAuth      = int32(3)
        rconTypeExec      = int32(2)
        rconTypeAuthReply = int32(2)
        rconAuthFailedID  = int32(-1)
)

type rconPacket struct {
        ID   int32
        Type int32
        Body string
}

func readRconPacket(conn net.Conn) (rconPacket, error) {
        var sizeBuf [4]byte
        if _, err := readFull(conn, sizeBuf[:]); err != nil {
                return rconPacket{}, err
        }
        size := int(binary.LittleEndian.Uint32(sizeBuf[:]))
        if size < 10 || size > 8192 {
                return rconPacket{}, fmt.Errorf("rcon: invalid packet size %d", size)
        }
        buf := make([]byte, size)
        if _, err := readFull(conn, buf); err != nil {
                return rconPacket{}, err
        }
        return rconPacket{
                ID:   int32(binary.LittleEndian.Uint32(buf[0:4])),
                Type: int32(binary.LittleEndian.Uint32(buf[4:8])),
                Body: string(buf[8 : size-2]),
        }, nil
}

func writeRconPacket(conn net.Conn, id int32, typ int32, body string) error {
        size := 4 + 4 + len(body) + 2
        buf := make([]byte, 4+size)
        binary.LittleEndian.PutUint32(buf[0:4], uint32(size))
        binary.LittleEndian.PutUint32(buf[4:8], uint32(id))
        binary.LittleEndian.PutUint32(buf[8:12], uint32(typ))
        copy(buf[12:], body)
        buf[4+size-2] = 0
        buf[4+size-1] = 0
        _, err := conn.Write(buf)
        return err
}

func readFull(conn net.Conn, buf []byte) (int, error) {
        total := 0
        for total < len(buf) {
                n, err := conn.Read(buf[total:])
                if err != nil {
                        return total, err
                }
                total += n
        }
        return total, nil
}

// rconExec dials host:port, authenticates, runs one command and returns the
// response body. Pooled packets after the response value are ignored.
func rconExec(host string, port int, password, command string, timeout time.Duration) (string, error) {
        if password == "" || command == "" {
                return "", fmt.Errorf("rcon: password and command are required")
        }
        conn, err := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", host, port), timeout)
        if err != nil {
                return "", fmt.Errorf("rcon: dial failed: %w", err)
        }
        defer conn.Close()
        deadline := time.Now().Add(timeout)
        _ = conn.SetDeadline(deadline)

        // Authenticate.
        if err := writeRconPacket(conn, 1, rconTypeAuth, password); err != nil {
                return "", fmt.Errorf("rcon: write auth: %w", err)
        }
        authResp, err := readRconPacket(conn)
        if err != nil {
                return "", fmt.Errorf("rcon: auth read: %w", err)
        }
        // Some servers send an extra value packet before the auth response; skip it.
        if authResp.Type != rconTypeAuthReply {
                authResp, err = readRconPacket(conn)
                if err != nil {
                        return "", fmt.Errorf("rcon: auth read: %w", err)
                }
        }
        if authResp.ID == rconAuthFailedID {
                return "", fmt.Errorf("rcon: authentication failed — wrong RCON password")
        }

        // Execute.
        if err := writeRconPacket(conn, 2, rconTypeExec, command); err != nil {
                return "", fmt.Errorf("rcon: write command: %w", err)
        }
        resp, err := readRconPacket(conn)
        if err != nil {
                return "", fmt.Errorf("rcon: response read: %w", err)
        }
        if resp.ID == rconAuthFailedID {
                return "", fmt.Errorf("rcon: command rejected")
        }
        return resp.Body, nil
}
