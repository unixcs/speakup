package store

import (
	"database/sql"
	"errors"
	"strings"
)

// 意见反馈（2026-12-18 需求三）：1:1 复刻微信官方反馈页，提交落自己后台。
// 三类 type：bug=功能异常 / suggestion=产品建议 / report=违规举报（主人拍板：
// 三类全进商家后台，官方反馈页退役）。

// Feedback type 常量。
const (
	FeedbackTypeBug        = "bug"
	FeedbackTypeSuggestion = "suggestion"
	FeedbackTypeReport     = "report"
)

// Feedback status 常量。
const (
	FeedbackStatusOpen       = "open"
	FeedbackStatusProcessing = "processing"
	FeedbackStatusResolved   = "resolved"
)

// Feedback types / statuses for validation.
var FeedbackTypes = map[string]bool{
	FeedbackTypeBug: true, FeedbackTypeSuggestion: true, FeedbackTypeReport: true,
}

var FeedbackStatuses = map[string]bool{
	FeedbackStatusOpen: true, FeedbackStatusProcessing: true, FeedbackStatusResolved: true,
}

// Feedback mirrors the feedbacks table.
type Feedback struct {
	ID           int64
	UserID       int64
	Nickname     string
	Type         string
	Category     string
	Content      string
	Contact      string
	AllowContact bool
	Images       string // JSON 数组字符串：["key1","key2"]
	Status       string
	CreatedAt    string
}

const feedbackColumns = `id, COALESCE(user_id,0), COALESCE(nickname,''), type, COALESCE(category,''),
	content, COALESCE(contact,''), COALESCE(allow_contact,1), COALESCE(images,'[]'), status, created_at`

func scanFeedback(s interface{ Scan(...any) error }) (*Feedback, error) {
	var f Feedback
	var userID, allowContact int
	err := s.Scan(&f.ID, &userID, &f.Nickname, &f.Type, &f.Category,
		&f.Content, &f.Contact, &allowContact, &f.Images, &f.Status, &f.CreatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	f.UserID = int64(userID)
	f.AllowContact = allowContact != 0
	return &f, nil
}

// CreateFeedback 插入一条反馈。images 为 JSON 数组字符串（调用方先校验 ≤4）。
func CreateFeedback(db *sql.DB, userID int64, nickname, typ, category, content, contact string,
	allowContact bool, imagesJSON string) (*Feedback, error) {
	now := NowUTC()
	uid := any(userID)
	if userID <= 0 {
		uid = nil
	}
	ac := 0
	if allowContact {
		ac = 1
	}
	res, err := db.Exec(`INSERT INTO feedbacks
		(user_id, nickname, type, category, content, contact, allow_contact, images, status, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		uid, nickname, typ, category, content, contact, ac, imagesJSON, FeedbackStatusOpen, now)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return GetFeedbackByID(db, id)
}

// GetFeedbackByID loads one feedback row.
func GetFeedbackByID(db *sql.DB, id int64) (*Feedback, error) {
	return scanFeedback(db.QueryRow(`SELECT `+feedbackColumns+` FROM feedbacks WHERE id=?`, id))
}

// UpdateFeedbackStatus 后台流转处理状态（open → processing → resolved，不做状态机强校验，
// 后台任何态互转都允许——处理人可能标错再改回）。
func UpdateFeedbackStatus(db *sql.DB, id int64, status string) error {
	if !FeedbackStatuses[status] {
		return errors.New("store: bad feedback status")
	}
	res, err := db.Exec(`UPDATE feedbacks SET status=? WHERE id=?`, status, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// ListFeedbacks 后台列表：status/type 过滤（空=不过滤）+ q 搜索（内容/昵称快照/用户ID 精确/联系方式）。
func ListFeedbacks(db *sql.DB, status, typ, q string, limit, offset int) ([]*Feedback, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}
	base := `SELECT ` + feedbackColumns + ` FROM feedbacks`
	var conds []string
	var args []any
	if status != "" {
		conds = append(conds, `status=?`)
		args = append(args, status)
	}
	if typ != "" {
		conds = append(conds, `type=?`)
		args = append(args, typ)
	}
	if qq := strings.TrimSpace(q); qq != "" {
		esc := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(qq)
		like := "%" + esc + "%"
		conds = append(conds, `(content LIKE ? ESCAPE '\' OR COALESCE(nickname,'') LIKE ? ESCAPE '\'
			OR COALESCE(contact,'') LIKE ? ESCAPE '\' OR CAST(COALESCE(user_id,0) AS TEXT)=?)`)
		args = append(args, like, like, like, qq)
	}
	query := base
	if len(conds) > 0 {
		query += ` WHERE ` + strings.Join(conds, ` AND `)
	}
	query += ` ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'processing' THEN 1 ELSE 2 END, id DESC LIMIT ? OFFSET ?`
	args = append(args, limit, offset)
	rows, err := db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]*Feedback, 0, 8)
	for rows.Next() {
		f, err := scanFeedback(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// CountFeedbacksByStatus 后台角标/统计用：按状态计数。
func CountFeedbacksByStatus(db *sql.DB) (open, processing, resolved int, err error) {
	rows, err := db.Query(`SELECT status, COUNT(*) FROM feedbacks GROUP BY status`)
	if err != nil {
		return 0, 0, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var st string
		var n int
		if err := rows.Scan(&st, &n); err != nil {
			return 0, 0, 0, err
		}
		switch st {
		case FeedbackStatusOpen:
			open = n
		case FeedbackStatusProcessing:
			processing = n
		case FeedbackStatusResolved:
			resolved = n
		}
	}
	return open, processing, resolved, rows.Err()
}

// FeedbackImageExists 校验图片 key 已登记且属于该用户
// （上传即入库；user_id 归属校验防引用他人 key 挂进自己单据，对抗审查 P2）。
func FeedbackImageExists(db *sql.DB, userID int64, key string) (bool, error) {
	var one int
	err := db.QueryRow(`SELECT 1 FROM feedback_images WHERE key=? AND user_id=? LIMIT 1`, key, userID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// RegisterFeedbackImage 上传图片登记（key 唯一）。
func RegisterFeedbackImage(db *sql.DB, key string, userID int64) error {
	uid := any(userID)
	if userID <= 0 {
		uid = nil
	}
	_, err := db.Exec(`INSERT INTO feedback_images (key, user_id, created_at) VALUES (?, ?, ?)`,
		key, uid, NowUTC())
	return err
}
