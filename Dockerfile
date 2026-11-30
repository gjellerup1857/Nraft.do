# ==========================================
# 階段 1：構建前端 Preact 10 靜態資源
# ==========================================
FROM node:20-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --prefer-offline --no-audit
COPY frontend/ ./
RUN npm run build

# ==========================================
# 階段 2：編譯 Go 輕量後端 Binary
# ==========================================
FROM golang:alpine AS backend-builder
WORKDIR /app/backend
RUN apk add --no-cache ca-certificates tzdata
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-w -s" -o /nraft-server cmd/server/main.go

# ==========================================
# 階段 3：極致輕量生產映像檔 (小於 30MB)
# ==========================================
FROM alpine:3.19
WORKDIR /app

# 安裝 CA 憑證以支援 HTTPS 與 Cloudflare R2 TLS 通訊
RUN apk --no-cache add ca-certificates tzdata curl && \
    mkdir -p /app/data /app/public /app/dist

# 複製構建產物
COPY --from=backend-builder /nraft-server /app/nraft-server
COPY --from=frontend-builder /app/frontend/dist /app/dist

# 環境變數預設值
ENV PORT=8080 \
    DATA_DIR=/app/data \
    STATIC_DIR=/app/dist

EXPOSE 8080

CMD ["/app/nraft-server"]
