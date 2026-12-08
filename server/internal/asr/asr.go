// Package asr calls an OpenAI-compatible audio transcription endpoint
// (SiliconFlow SenseVoice / XingChenASR class services).
//
// 2026-12-03 拍板：H5 端「录音→文字→AI 点评」链路的服务端批处理转写；
// 实时流式转写不接（小程序上线后走微信同声传译插件免费额度）。
package asr

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"time"
)

// Err codes surfaced as rounds.error_code through the review pipeline.
const (
	CodeDisabled  = "asr_disabled"
	CodeTimeout   = "asr_timeout"
	CodeUpstream  = "asr_upstream"
	CodeBadAudio  = "asr_bad_audio"
	CodeEmptyText = "asr_empty_text"
)

// Error carries a stable error code, mirroring review.Error semantics.
type Error struct {
	Code string
	Err  error
}

func (e *Error) Error() string { return fmt.Sprintf("asr: %s: %v", e.Code, e.Err) }
func (e *Error) Unwrap() error { return e.Err }

// CodeOf extracts the stable code from an asr error chain.
func CodeOf(err error) string {
	var ae *Error
	if err == nil {
		return ""
	}
	if errorsAs(err, &ae) && ae.Code != "" {
		return ae.Code
	}
	if strings.Contains(err.Error(), "context deadline exceeded") {
		return CodeTimeout
	}
	return CodeUpstream
}

// errorsAs is a tiny wrapper so the package does not import errors twice.
func errorsAs(err error, target **Error) bool {
	for err != nil {
		if e, ok := err.(*Error); ok {
			*target = e
			return true
		}
		u, ok := err.(interface{ Unwrap() error })
		if !ok {
			return false
		}
		err = u.Unwrap()
	}
	return false
}

// Client posts audio to a transcription endpoint and returns plain text.
type Client struct {
	baseURL string
	apiKey  string
	model   string
	http    *http.Client
}

// New builds an ASR client. Empty baseURL/apiKey/model yields a disabled client.
func New(baseURL, apiKey, model string) *Client {
	return &Client{
		baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		apiKey:  strings.TrimSpace(apiKey),
		model:   strings.TrimSpace(model),
		http:    &http.Client{Timeout: 30 * time.Second},
	}
}

// Enabled reports whether transcription can actually run.
func (c *Client) Enabled() bool {
	return c != nil && c.baseURL != "" && c.apiKey != "" && c.model != ""
}

// Transcribe converts one audio segment (mp3 bytes) into text.
func (c *Client) Transcribe(ctx context.Context, audio []byte, filename string) (string, error) {
	if !c.Enabled() {
		return "", &Error{Code: CodeDisabled, Err: fmt.Errorf("asr not configured")}
	}
	if len(audio) == 0 {
		return "", &Error{Code: CodeBadAudio, Err: fmt.Errorf("empty audio payload")}
	}
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("file", filename)
	if err != nil {
		return "", &Error{Code: CodeUpstream, Err: err}
	}
	if _, err := fw.Write(audio); err != nil {
		return "", &Error{Code: CodeUpstream, Err: err}
	}
	if err := mw.WriteField("model", c.model); err != nil {
		return "", &Error{Code: CodeUpstream, Err: err}
	}
	if err := mw.Close(); err != nil {
		return "", &Error{Code: CodeUpstream, Err: err}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/audio/transcriptions", &buf)
	if err != nil {
		return "", &Error{Code: CodeUpstream, Err: err}
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Content-Type", mw.FormDataContentType())

	resp, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return "", &Error{Code: CodeTimeout, Err: err}
		}
		return "", &Error{Code: CodeUpstream, Err: err}
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", &Error{Code: CodeUpstream, Err: err}
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return "", &Error{Code: CodeUpstream, Err: fmt.Errorf("asr auth rejected (status 401)")}
	}
	if resp.StatusCode >= 400 {
		return "", &Error{Code: CodeUpstream, Err: fmt.Errorf("asr status %d: %.200s", resp.StatusCode, string(body))}
	}
	var out struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return "", &Error{Code: CodeUpstream, Err: fmt.Errorf("bad asr response: %w", err)}
	}
	text := strings.TrimSpace(out.Text)
	if text == "" {
		return "", &Error{Code: CodeEmptyText, Err: fmt.Errorf("asr returned no text")}
	}
	return text, nil
}
