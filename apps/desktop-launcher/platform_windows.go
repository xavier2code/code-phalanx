//go:build windows

package main

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
)

func appDataDir() (string, error) {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		base = filepath.Join(home, "AppData", "Local")
	}
	return filepath.Join(base, "PiPlatform"), nil
}

func acquireSingleInstance(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		if os.IsExist(err) {
			return nil, fmt.Errorf("lock busy")
		}
		return nil, err
	}
	_, _ = fmt.Fprintf(f, "%d\n", os.Getpid())
	return f, nil
}

func releaseSingleInstance(f *os.File, path string) {
	if f != nil {
		_ = f.Close()
	}
	_ = os.Remove(path)
}

var _ = net.IP{}
