import type { NextConfig } from "next";

// このアプリの画面を、別のWebアプリのページに iframe で埋め込んでよいアドレス（スペースかカンマ区切り。例：https://app.example.jp）。
// 未設定のときは、他のサイトへの埋め込みを許可しない。
const embedAllowedOrigins = (process.env.EMBED_ALLOWED_ORIGINS ?? "")
  .split(/[\s,]+/)
  .filter(Boolean)
  .join(" ");

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: `frame-ancestors 'self'${embedAllowedOrigins ? ` ${embedAllowedOrigins}` : ""}` },
        ],
      },
    ];
  },
};

export default nextConfig;
