package auth

import (
	"context"
	"errors"
	"net/http"
	"strings"
)

type contextKey string

const (
	UserIDKey      contextKey = "userId"
	WorkspaceIDKey contextKey = "workspaceId"
)

// AuthMiddleware 驗證請求頭中的 JWT 並注入上下文
func AuthMiddleware(next http.Handler) http.Handler {
	return AuthMiddlewareWithRevocation(nil)(next)
}

// AuthMiddlewareWithRevocation 驗證請求頭中的 JWT 與單帳號工作階段撤銷版本並注入上下文
func AuthMiddlewareWithRevocation(checker TokenVersionChecker) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			authHeader := r.Header.Get("Authorization")
			if authHeader == "" {
				http.Error(w, `{"error":"Authorization header required"}`, http.StatusUnauthorized)
				return
			}

			parts := strings.SplitN(strings.TrimSpace(authHeader), " ", 2)
			if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || strings.TrimSpace(parts[1]) == "" {
				http.Error(w, `{"error":"Invalid authorization header format"}`, http.StatusUnauthorized)
				return
			}

			claims, err := ValidateTokenWithVersion(strings.TrimSpace(parts[1]), checker)
			if err != nil {
				if errors.Is(err, ErrTokenRevoked) {
					http.Error(w, `{"error":"Token has been revoked"}`, http.StatusUnauthorized)
					return
				}
				http.Error(w, `{"error":"Invalid or expired token"}`, http.StatusUnauthorized)
				return
			}

			ctx := context.WithValue(r.Context(), UserIDKey, claims.UserID)
			ctx = context.WithValue(ctx, WorkspaceIDKey, claims.WorkspaceID)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func GetUserID(r *http.Request) string {
	if val, ok := r.Context().Value(UserIDKey).(string); ok {
		return val
	}
	return ""
}

func GetWorkspaceID(r *http.Request) string {
	if val, ok := r.Context().Value(WorkspaceIDKey).(string); ok {
		return val
	}
	return ""
}
