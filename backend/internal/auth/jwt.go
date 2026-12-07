package auth

import (
	"errors"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"nraft.do/backend/internal/model"
)

var jwtSecret = []byte("nraft-do-secure-file-vault-token-key-2026")

func SetSecret(secret string) {
	if secret != "" {
		jwtSecret = []byte(secret)
	}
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
	claims := model.AuthClaims{
		UserID:       userID,
		WorkspaceID:  workspaceID,
		TokenVersion: tokenVersion,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(7 * 24 * time.Hour)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
			Issuer:    "nraft.do",
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(jwtSecret)
}

// ValidateToken 驗證並解密 JWT
func ValidateToken(tokenString string) (*model.AuthClaims, error) {
	token, err := jwt.ParseWithClaims(tokenString, &model.AuthClaims{}, func(t *jwt.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, errors.New("unexpected signing method")
		}
		return jwtSecret, nil
	})

	if err != nil {
		return nil, err
	}

	if claims, ok := token.Claims.(*model.AuthClaims); ok && token.Valid {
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
	claims := InviteClaims{
		WorkspaceID:   wsID,
		WorkspaceName: wsName,
		InviterEmail:  inviterEmail,
		InviterName:   inviterName,
		InviteEmail:   inviteEmail,
		Role:          role,
		RegisteredClaims: jwt.RegisteredClaims{
			ID:        inviteID,
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(7 * 24 * time.Hour)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
			Issuer:    "nraft.do",
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := token.SignedString(jwtSecret)
	return signed, inviteID, err
}

// GenerateInviteToken 為工作區成員邀請簽發 7 天有效期的 Magic Link 憑證
func GenerateInviteToken(wsID, wsName, inviterEmail, inviterName, inviteEmail, role string) (string, error) {
	signed, _, err := GenerateInviteTokenWithID(wsID, wsName, inviterEmail, inviterName, inviteEmail, role)
	return signed, err
}

// ValidateInviteToken 驗證工作區邀請 Magic Link 憑證
func ValidateInviteToken(tokenString string) (*InviteClaims, error) {
	token, err := jwt.ParseWithClaims(tokenString, &InviteClaims{}, func(t *jwt.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, errors.New("unexpected signing method")
		}
		return jwtSecret, nil
	})

	if err != nil {
		return nil, err
	}

	if claims, ok := token.Claims.(*InviteClaims); ok && token.Valid {
		return claims, nil
	}

	return nil, errors.New("invalid invite token claims")
}
