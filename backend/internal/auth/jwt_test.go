package auth

import (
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
