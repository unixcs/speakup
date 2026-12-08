package store

import (
	"database/sql"
	"errors"
)

// ErrNotFound is returned when a requested row does not exist.
var ErrNotFound = errors.New("store: not found")

// User mirrors the users table.
type User struct {
	ID              int64
	OpenID          string
	DeviceID        string
	IsDemo          bool
	Nickname        string
	MemberUntil     string
	FreeUsed        int
	MemberDay       string
	MemberUsedToday int
	PlanStartDate   string
	CreatedAt       string
}

const userColumns = `id, COALESCE(openid,''), COALESCE(device_id,''), COALESCE(is_demo,0), COALESCE(nickname,''),
	COALESCE(member_until,''), COALESCE(free_used,0), COALESCE(member_day,''), COALESCE(member_used_today,0),
	COALESCE(plan_start_date,''), created_at`

func scanUser(s interface{ Scan(...any) error }) (*User, error) {
	var u User
	var isDemo int
	err := s.Scan(&u.ID, &u.OpenID, &u.DeviceID, &isDemo, &u.Nickname,
		&u.MemberUntil, &u.FreeUsed, &u.MemberDay, &u.MemberUsedToday,
		&u.PlanStartDate, &u.CreatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	u.IsDemo = isDemo != 0
	return &u, nil
}

// GetUserByID loads a user by primary key.
func GetUserByID(db *sql.DB, id int64) (*User, error) {
	return scanUser(db.QueryRow(`SELECT `+userColumns+` FROM users WHERE id=?`, id))
}

// GetUserByOpenID loads a user by WeChat openid.
func GetUserByOpenID(db *sql.DB, openid string) (*User, error) {
	return scanUser(db.QueryRow(`SELECT `+userColumns+` FROM users WHERE openid=?`, openid))
}

// GetUserByDeviceID loads a demo user by device id.
func GetUserByDeviceID(db *sql.DB, deviceID string) (*User, error) {
	return scanUser(db.QueryRow(`SELECT `+userColumns+` FROM users WHERE device_id=?`, deviceID))
}

// CreateUser inserts a user with either an openid or a device id.
func CreateUser(db *sql.DB, openid, deviceID string, isDemo bool) (*User, error) {
	now := NowUTC()
	var openidArg, deviceArg any
	if openid != "" {
		openidArg = openid
	}
	if deviceID != "" {
		deviceArg = deviceID
	}
	demo := 0
	if isDemo {
		demo = 1
	}
	res, err := db.Exec(`INSERT INTO users (openid, device_id, is_demo, created_at) VALUES (?, ?, ?, ?)`,
		openidArg, deviceArg, demo, now)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return GetUserByID(db, id)
}

// UpdateNickname sets the user's display nickname.
func UpdateNickname(db *sql.DB, id int64, nickname string) error {
	_, err := db.Exec(`UPDATE users SET nickname=? WHERE id=?`, nickname, id)
	return err
}

// IsMember reports whether member_until covers the given local day.
func (u *User) IsMember(today string) bool {
	return u.MemberUntil != "" && u.MemberUntil >= today
}
