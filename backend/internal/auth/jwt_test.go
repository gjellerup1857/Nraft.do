package auth

import (
	"errors"
	"testing"
)

func TestSetSecret_RotatesJWTSigningKey(t *testing.T) {
	const defaultKey = "nraft-do-secure-file-vault-token-key-2026"
	t.Cleanup(func() {
		SetSecret(defaultKey)
	})

	// 1. 以預設金鑰簽發之 Token，在切換新 JWT_SECRET 後應失效
	SetSecret(defaultKey)
	oldToken, err := GenerateToken("user-1", "ws-1")
	if err != nil {
		t.Fatalf("GenerateToken (default key) 失敗: %v", err)
	}

	SetSecret("rotated-high-entropy-secret-2026")
	if _, err := ValidateToken(oldToken); err == nil {
		t.Fatalf("輪換 JWT_SECRET 後，舊金鑰簽發的 Token 不應通過驗證")
	}

	// 2. 新金鑰簽發之 Token 應能正確驗證解析
	newToken, err := GenerateToken("user-1", "ws-1")
	if err != nil {
		t.Fatalf("GenerateToken (rotated key) 失敗: %v", err)
	}
	claims, err := ValidateToken(newToken)
	if err != nil {
		t.Fatalf("ValidateToken (rotated key) 驗證失敗: %v", err)
	}
	if claims.UserID != "user-1" || claims.WorkspaceID != "ws-1" {
		t.Fatalf("解析出的 Claims 不符預期: %+v", claims)
	}

	// 3. 空字串不得覆蓋現有金鑰
	SetSecret("")
	if _, err := ValidateToken(newToken); err != nil {
		t.Fatalf("SetSecret 空字串不應重置現有驗證金鑰: %v", err)
	}
}

func TestValidateTokenWithVersion_RevocationAndBackwardCompat(t *testing.T) {
	tokV0, err := GenerateToken("usr-tv-1", "ws-1")
	if err != nil {
		t.Fatalf("GenerateToken 失敗: %v", err)
	}
	tokV2, err := GenerateTokenWithVersion("usr-tv-1", "ws-1", 2)
	if err != nil {
		t.Fatalf("GenerateTokenWithVersion 失敗: %v", err)
	}

	// 1. 既有版本 0 與資料庫版本 0 相容放行
	if _, err := ValidateTokenWithVersion(tokV0, func(string) (int64, bool) { return 0, true }); err != nil {
		t.Fatalf("版本 0 對齊時應放行，實際: %v", err)
	}

	// 2. 帳號遞增為版本 2 後，版本 0 必須回 ErrTokenRevoked，版本 2 放行
	if _, err := ValidateTokenWithVersion(tokV0, func(string) (int64, bool) { return 2, true }); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("舊版本 Token 預期 ErrTokenRevoked，實際: %v", err)
	}
	if claims, err := ValidateTokenWithVersion(tokV2, func(string) (int64, bool) { return 2, true }); err != nil || claims.TokenVersion != 2 {
		t.Fatalf("最新版本 Token 應通過驗證，實際 claims=%+v err=%v", claims, err)
	}

	// 3. 找不到用戶記錄時：v0 保持向後相容，tv>0 拒絕
	if _, err := ValidateTokenWithVersion(tokV0, func(string) (int64, bool) { return 0, false }); err != nil {
		t.Fatalf("找不到記錄且 tv=0 應相容放行，實際: %v", err)
	}
	if _, err := ValidateTokenWithVersion(tokV2, func(string) (int64, bool) { return 0, false }); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("找不到記錄且 tv>0 預期 ErrTokenRevoked，實際: %v", err)
	}
}
