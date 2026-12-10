package auth

import (
	"crypto/rand"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"nraft.do/backend/internal/model"
)

const (
	JWTIssuer         = "nraft.do"
	JWTAudienceAuth   = "nraft.do:auth"
	JWTAudienceInvite = "nraft.do:invite"
)

var (
	jwtSecretMu sync.RWMutex
	jwtSecret   []byte
)

func init() {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		panic("auth: failed to initialize random fallback JWT secret: " + err.Error())
	}
	jwtSecret = buf
}

func getSecret() []byte {
	jwtSecretMu.RLock()
	secret := jwtSecret
	jwtSecretMu.RUnlock()
	return secret
}

func SetSecret(secret string) {
	if secret != "" {
		jwtSecretMu.Lock()
		jwtSecret = []byte(secret)
		jwtSecretMu.Unlock()
	}
}

func hasAudience(auds jwt.ClaimStrings, target string) bool {
	for _, a := range auds {
		if a == target {
			return true
		}
	}
	return false
}

// ErrTokenRevoked 表示該 JWT 對應的帳號工作階段版本已撤銷
var ErrTokenRevoked = errors.New("token has been revoked")

// TokenVersionChecker 查詢指定使用者目前的權威工作階段版本號
type TokenVersionChecker func(userID string) (currentVersion int64, found bool)

// GenerateToken 為使用者簽發 7 天有效期的 JWT（預設版本 0，向後相容既有呼叫）
func GenerateToken(userID, workspaceID string) (string, error) {
	return GenerateTokenWithVersion(userID, workspaceID, 0)
}

// GenerateTokenWithVersion 為使用者簽發攜帶工作階段版本號的 7 天有效期 JWT
func GenerateTokenWithVersion(userID, workspaceID string, tokenVersion int64) (string, error) {
	now := time.Now()
	claims := model.AuthClaims{
		UserID:       userID,
		WorkspaceID:  workspaceID,
		TokenVersion: tokenVersion,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(now.Add(7 * 24 * time.Hour)),
			IssuedAt:  jwt.NewNumericDate(now),
			Issuer:    JWTIssuer,
			Audience:  jwt.ClaimStrings{JWTAudienceAuth},
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(getSecret())
}

// ValidateToken 驗證並解密 JWT（強制 HS256、exp、iss、aud 隔離與非空 userId）
func ValidateToken(tokenString string) (*model.AuthClaims, error) {
	token, err := jwt.ParseWithClaims(
		tokenString,
		&model.AuthClaims{},
		func(t *jwt.Token) (interface{}, error) {
			if t.Method != jwt.SigningMethodHS256 {
				return nil, errors.New("unexpected signing method")
			}
			return getSecret(), nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithExpirationRequired(),
		jwt.WithIssuer(JWTIssuer),
	)

	if err != nil {
		return nil, err
	}

	if claims, ok := token.Claims.(*model.AuthClaims); ok && token.Valid {
		if len(claims.Audience) > 0 && !hasAudience(claims.Audience, JWTAudienceAuth) {
			return nil, errors.New("invalid token audience")
		}
		if strings.TrimSpace(claims.UserID) == "" {
			return nil, errors.New("missing userId in token")
		}
		return claims, nil
	}

	return nil, errors.New("invalid token claims")
}

// ValidateTokenWithVersion 驗證 JWT 簽章、有效期與單帳號工作階段撤銷版本（舊版 tokenVersion=0 與無版本欄位之舊資料完全向後相容）
func ValidateTokenWithVersion(tokenString string, checker TokenVersionChecker) (*model.AuthClaims, error) {
	claims, err := ValidateToken(tokenString)
	if err != nil {
		return nil, err
	}
	if checker != nil {
		currentVersion, found := checker(claims.UserID)
		if found {
			if claims.TokenVersion != currentVersion {
				return nil, ErrTokenRevoked
			}
		} else if claims.TokenVersion > 0 {
			return nil, ErrTokenRevoked
		}
	}
	return claims, nil
}

// InviteClaims 工作區邀請 Magic Link 專屬憑證
type InviteClaims struct {
	WorkspaceID   string `json:"workspaceId"`
	WorkspaceName string `json:"workspaceName"`
	InviterEmail  string `json:"inviterEmail"`
	InviterName   string `json:"inviterName"`
	InviteEmail   string `json:"inviteEmail"`
	Role          string `json:"role"`
	jwt.RegisteredClaims
}

// GenerateInviteTokenWithID 為工作區成員邀請簽發 7 天有效期的 Magic Link 憑證，並回傳唯一 nonce ID (jti) 供撤銷與一次性檢核
func GenerateInviteTokenWithID(wsID, wsName, inviterEmail, inviterName, inviteEmail, role string) (string, string, error) {
	inviteID := "inv-" + uuid.New().String()
	now := time.Now()
	claims := InviteClaims{
		WorkspaceID:   wsID,
		WorkspaceName: wsName,
		InviterEmail:  inviterEmail,
		InviterName:   inviterName,
		InviteEmail:   inviteEmail,
		Role:          role,
		RegisteredClaims: jwt.RegisteredClaims{
			ID:        inviteID,
			ExpiresAt: jwt.NewNumericDate(now.Add(7 * 24 * time.Hour)),
			IssuedAt:  jwt.NewNumericDate(now),
			Issuer:    JWTIssuer,
			Audience:  jwt.ClaimStrings{JWTAudienceInvite},
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := token.SignedString(getSecret())
	return signed, inviteID, err
}

// GenerateInviteToken 為工作區成員邀請簽發 7 天有效期的 Magic Link 憑證
func GenerateInviteToken(wsID, wsName, inviterEmail, inviterName, inviteEmail, role string) (string, error) {
	signed, _, err := GenerateInviteTokenWithID(wsID, wsName, inviterEmail, inviterName, inviteEmail, role)
	return signed, err
}

// ValidateInviteToken 驗證工作區邀請 Magic Link 憑證（強制 HS256、exp、iss 與 aud 隔離）
func ValidateInviteToken(tokenString string) (*InviteClaims, error) {
	token, err := jwt.ParseWithClaims(
		tokenString,
		&InviteClaims{},
		func(t *jwt.Token) (interface{}, error) {
			if t.Method != jwt.SigningMethodHS256 {
				return nil, errors.New("unexpected signing method")
			}
			return getSecret(), nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithExpirationRequired(),
		jwt.WithIssuer(JWTIssuer),
	)

	if err != nil {
		return nil, err
	}

	if claims, ok := token.Claims.(*InviteClaims); ok && token.Valid {
		if len(claims.Audience) > 0 && !hasAudience(claims.Audience, JWTAudienceInvite) {
			return nil, errors.New("invalid invite token audience")
		}
		if strings.TrimSpace(claims.WorkspaceID) == "" || strings.TrimSpace(claims.InviteEmail) == "" {
			return nil, errors.New("invalid invite token claims")
		}
		return claims, nil
	}

	return nil, errors.New("invalid invite token claims")
}
