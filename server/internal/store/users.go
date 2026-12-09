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

// SetModuleVisit upserts the user's last-visit timestamp for a module key
// ('topic' / 'story' / 'scene:<大类名>'). Used by the home-screen New badge.
func SetModuleVisit(db *sql.DB, userID int64, module, visitedAt string) error {
	_, err := db.Exec(`INSERT INTO module_visits (user_id, module, visited_at) VALUES (?, ?, ?)
		ON CONFLICT(user_id, module) DO UPDATE SET visited_at=excluded.visited_at`,
		userID, module, visitedAt)
	return err
}

// LoadModuleVisits returns the user's module -> last-visit-time map.
func LoadModuleVisits(db *sql.DB, userID int64) (map[string]string, error) {
	rows, err := db.Query(`SELECT module, visited_at FROM module_visits WHERE user_id=?`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]string)
	for rows.Next() {
		var m, t string
		if err := rows.Scan(&m, &t); err != nil {
			return nil, err
		}
		out[m] = t
	}
	return out, rows.Err()
}

// CountNewSince reports whether any enabled row of the given table
// (with the optional category filter) was created after `since`.
// Used by the home New-badge logic; enabled=0 rows never trigger.
func CountNewSince(db *sql.DB, table string, category string, since string) (bool, error) {
	query := `SELECT EXISTS(SELECT 1 FROM ` + table + ` WHERE enabled=1 AND created_at > ?`
	args := []any{since}
	if category != "" {
		query += ` AND category = ?`
		args = append(args, category)
	}
	query += `)`
	var ok bool
	if err := db.QueryRow(query, args...).Scan(&ok); err != nil {
		return false, err
	}
	return ok, nil
}
