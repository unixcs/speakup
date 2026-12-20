package api

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/store"
)

// 意见反馈（2026-12-18 需求三）：1:1 复刻微信官方反馈页 + 商家后台闭环。
// 两步式提交：① POST /v1/feedback/image 单图上传（multipart）→ {key}
// ② POST /v1/feedback JSON 提交单（images 引用 ① 的 key，≤4）。
// 图片只落 dataDir/feedback/，读取仅走 /admin/api/feedback-image/{key}（withAdmin），
// 不公开 URL —— 截图可能含用户隐私内容。

const (
	feedbackContentMin = 10  // 与官方口径一致：10 个字以上
	feedbackContentMax = 200 // 与官方 0/200 一致
	feedbackImagesMax  = 4   // 官方 截图(0/4)
	feedbackImageBytes = 5 << 20
	feedbackContactMax = 100
)

// feedbackCategories 各类型的合法子类（与小程序页面选项一一对应，服务端白名单）。
var feedbackCategories = map[string]map[string]bool{
	store.FeedbackTypeBug: {
		"无法打开小程序": true, "小程序闪退": true, "卡顿": true, "黑屏白屏": true,
		"死机": true, "界面错位": true, "界面加载慢": true, "其他异常": true,
	},
	store.FeedbackTypeSuggestion: {}, // 产品建议无子类（官方口径：直接进表单）
	store.FeedbackTypeReport: {
		"欺诈": true, "色情低俗": true, "诱导": true, "传播不实信息": true,
		"违法犯罪": true, "骚扰": true, "侵权（诽谤、抄袭）": true, "混淆他人投诉": true,
		"恶意营销": true, "与服务类目不符": true, "其他投诉": true,
	},
}

// feedbackImageExt 允许的图片扩展名（wx.chooseMedia 产出 jpg/png；webp 兜底）。
var feedbackImageExt = map[string]string{
	".jpg": "", ".jpeg": "", ".png": "", ".webp": "",
}

type feedbackReq struct {
	Type         string   `json:"type"`
	Category     string   `json:"category"`
	Content      string   `json:"content"`
	Contact      string   `json:"contact"`
	AllowContact *bool    `json:"allow_contact"`
	Images       []string `json:"images"`
}

// feedbackDir 反馈图片落盘目录（dataDir/feedback）。audioDir = dataDir/audio，
// 上取一级即为 dataDir（与音频同盘同生命周期，janitor 思路不适用于反馈图片：
// 反馈是后台处理凭据，永久保留）。
func (s *Server) feedbackDir() string {
	return filepath.Join(filepath.Dir(s.audioDir), "feedback")
}

// handleFeedbackSubmit POST /v1/feedback
func (s *Server) handleFeedbackSubmit(w http.ResponseWriter, r *http.Request, u *store.User) {
	if !s.feedbackLimiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "反馈提交过于频繁，请稍后再试")
		return
	}
	var req feedbackReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "bad_json", "请求数据格式错误")
		return
	}
	typ := strings.TrimSpace(req.Type)
	if !store.FeedbackTypes[typ] {
		httpx.Error(w, http.StatusBadRequest, "bad_type", "请选择反馈类型")
		return
	}
	category := strings.TrimSpace(req.Category)
	if allowed := feedbackCategories[typ]; len(allowed) > 0 && !allowed[category] {
		httpx.Error(w, http.StatusBadRequest, "bad_category", "请选择反馈"+map[string]string{
			store.FeedbackTypeBug: "内容", store.FeedbackTypeReport: "原因",
		}[typ])
		return
	}
	content := strings.TrimSpace(req.Content)
	if n := len([]rune(content)); n < feedbackContentMin || n > feedbackContentMax {
		httpx.Error(w, http.StatusBadRequest, "bad_content", "请填写 10 个字以上的问题描述（最多 200 字）")
		return
	}
	contact := strings.TrimSpace(req.Contact)
	if len([]rune(contact)) > feedbackContactMax {
		httpx.Error(w, http.StatusBadRequest, "bad_contact", "联系方式过长")
		return
	}
	allowContact := true // 官方默认勾选
	if req.AllowContact != nil {
		allowContact = *req.AllowContact
	}
	// images：先去重再校验数量与登记存在性
	seen := make(map[string]bool, len(req.Images))
	keys := make([]string, 0, len(req.Images))
	for _, k := range req.Images {
		k = strings.TrimSpace(k)
		if k == "" || seen[k] {
			continue
		}
		seen[k] = true
		keys = append(keys, k)
	}
	if len(keys) > feedbackImagesMax {
		httpx.Error(w, http.StatusBadRequest, "too_many_images", "截图最多 4 张")
		return
	}
	for _, k := range keys {
		if !feedbackKeyShape(k) {
			httpx.Error(w, http.StatusBadRequest, "bad_image", "截图引用无效")
			return
		}
		ok, err := store.FeedbackImageExists(s.db, u.ID, k)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		if !ok {
			httpx.Error(w, http.StatusBadRequest, "image_not_found", "部分截图已失效，请重新上传")
			return
		}
	}
	imagesJSON, _ := json.Marshal(keys)
	f, err := store.CreateFeedback(s.db, u.ID, u.Nickname, typ, category, content, contact,
		allowContact, string(imagesJSON))
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"id": f.ID, "status": f.Status})
}

// feedbackKeyShape 上传 key 形状：32 位 hex + 允许扩展名（防路径穿越/捏造）。
func feedbackKeyShape(key string) bool {
	if len(key) != 32+4 && len(key) != 32+5 {
		return false
	}
	dot := strings.LastIndexByte(key, '.')
	if dot != 32 {
		return false
	}
	if _, ok := feedbackImageExt[strings.ToLower(key[dot:])]; !ok {
		return false
	}
	for _, c := range key[:32] {
		if !strings.ContainsRune("0123456789abcdef", c) {
			return false
		}
	}
	return true
}

// handleFeedbackImageUpload POST /v1/feedback/image（multipart 单图，≤5MB）
func (s *Server) handleFeedbackImageUpload(w http.ResponseWriter, r *http.Request, u *store.User) {
	if !s.feedbackImageLimiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "上传过于频繁，请稍后再试")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, feedbackImageBytes+1<<10)
	if err := r.ParseMultipartForm(4 << 20); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			httpx.Error(w, http.StatusRequestEntityTooLarge, "image_too_large", "单张截图不能超过 5MB")
			return
		}
		httpx.Error(w, http.StatusBadRequest, "bad_multipart", "上传数据格式错误")
		return
	}
	defer r.MultipartForm.RemoveAll()
	files := r.MultipartForm.File["image"]
	if len(files) == 0 {
		files = r.MultipartForm.File["image[]"]
	}
	if len(files) != 1 {
		httpx.Error(w, http.StatusBadRequest, "image_required", "请上传一张截图")
		return
	}
	fh := files[0]
	ext := strings.ToLower(filepath.Ext(fh.Filename))
	if fh.Size == 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_image", "截图文件为空")
		return
	}
	if fh.Size > feedbackImageBytes {
		httpx.Error(w, http.StatusRequestEntityTooLarge, "image_too_large", "单张截图不能超过 5MB")
		return
	}
	if _, ok := feedbackImageExt[ext]; !ok {
		httpx.Error(w, http.StatusUnprocessableEntity, "bad_image_type", "截图仅支持 jpg/png/webp")
		return
	}
	f, err := fh.Open()
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "bad_image", "截图无法读取")
		return
	}
	defer f.Close()
	buf, err := io.ReadAll(io.LimitReader(f, feedbackImageBytes+1))
	if err != nil || len(buf) == 0 || len(buf) > feedbackImageBytes {
		httpx.Error(w, http.StatusBadRequest, "bad_image", "截图无法读取")
		return
	}
	// 魔数校验（不信任扩展名）：jpg FFD8FF / png 89504E47 / webp RIFF....WEBP
	if !imageMagicOK(buf, ext) {
		httpx.Error(w, http.StatusUnprocessableEntity, "bad_image_type", "文件内容与图片格式不符")
		return
	}
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		s.writeErr(w, err)
		return
	}
	key := hex.EncodeToString(b[:]) + ext
	dir := s.feedbackDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		s.writeErr(w, err)
		return
	}
	if err := os.WriteFile(filepath.Join(dir, key), buf, 0o644); err != nil {
		s.writeErr(w, err)
		return
	}
	if err := store.RegisterFeedbackImage(s.db, key, u.ID); err != nil {
		_ = os.Remove(filepath.Join(dir, key)) // 登记失败不留孤儿文件
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"key": key})
}

// handleNicknameRandom GET /v1/nickname/random（改名弹层「换一个」）
// v0.2.62 bug2：改用独立桶（30/min）——原共用 meLimiter(10/min)，与 PUT /v1/me 同烧，
// 连点重摇几下就 429，之后令牌按 10/min 回补，用户看起来像「点了没反应」。
func (s *Server) handleNicknameRandom(w http.ResponseWriter, r *http.Request, u *store.User) {
	if !s.nicknameLimiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "操作过于频繁，请稍后再试")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"nickname": store.RandomNickname()})
}

// imageMagicOK 魔数校验：不信任扩展名，按文件头判定真实格式。
func imageMagicOK(buf []byte, ext string) bool {
	if len(buf) < 12 {
		return false
	}
	switch ext {
	case ".jpg", ".jpeg":
		return buf[0] == 0xFF && buf[1] == 0xD8 && buf[2] == 0xFF
	case ".png":
		return buf[0] == 0x89 && buf[1] == 0x50 && buf[2] == 0x4E && buf[3] == 0x47
	case ".webp":
		return string(buf[0:4]) == "RIFF" && string(buf[8:12]) == "WEBP"
	}
	return false
}

// handleFeedbackImageServe GET /admin/api/feedback-image/{key}（withAdmin）
func (s *Server) handleFeedbackImageServe(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	if !feedbackKeyShape(key) {
		httpx.Error(w, http.StatusBadRequest, "bad_key", "无效的图片标识")
		return
	}
	full := filepath.Join(s.feedbackDir(), key)
	f, err := os.Open(full)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			httpx.Error(w, http.StatusNotFound, "image_not_found", "图片不存在")
			return
		}
		s.writeErr(w, err)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	ctype := "application/octet-stream"
	switch strings.ToLower(filepath.Ext(key)) {
	case ".jpg", ".jpeg":
		ctype = "image/jpeg"
	case ".png":
		ctype = "image/png"
	case ".webp":
		ctype = "image/webp"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("X-Content-Type-Options", "nosniff") // 防御纵深：魔数校验之外再断嗅探（对抗审查 P2）
	w.Header().Set("Cache-Control", "private, max-age=3600")
	http.ServeContent(w, r, key, st.ModTime(), f)
}
