// Package server exposes the embedded frontend bundles. The embed directives
// must live at the module root because go:embed paths are resolved relative to
// the source file and may not contain "..".
package server

import (
	"embed"
	"io/fs"
)

//go:embed web/demo web/admin
var webFiles embed.FS

// DemoFS returns the embedded H5 demo site rooted at web/demo.
func DemoFS() (fs.FS, error) { return fs.Sub(webFiles, "web/demo") }

// AdminFS returns the embedded admin SPA rooted at web/admin.
func AdminFS() (fs.FS, error) { return fs.Sub(webFiles, "web/admin") }
