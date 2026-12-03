import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// 別のWebアプリに、このダッシュボードを埋め込むときの自動ログイン用トークン（HS256のJWT）。
// 別アプリ側が、ログイン中のOPのメールアドレスを入れて署名し、埋め込み用のアドレスに付けて渡す。
//   claims: { email, aud: "arbor-sales-embed", iat, exp }（有効期間は最長10分）
// 署名の鍵は、両方のアプリが環境変数 EMBED_SSO_SECRET に同じ値を持つ。
export const EMBED_AUDIENCE = "arbor-sales-embed";
const MAX_LIFETIME_SECONDS = 10 * 60;

const decodeSegment = (segment: string): unknown => JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));

export function verifyEmbedToken(token: string): { ok: true; email: string } | { ok: false; error: string } {
  const secret = process.env.EMBED_SSO_SECRET;
  if (!secret || secret.length < 32) return { ok: false, error: "埋め込みの自動ログインは、まだ設定されていません。" };

  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, error: "トークンの形式が不正です。" };
  const [headerPart, payloadPart, signaturePart] = parts;

  try {
    const header = decodeSegment(headerPart) as { alg?: string };
    if (header.alg !== "HS256") return { ok: false, error: "トークンの署名方式が不正です。" };

    const expected = createHmac("sha256", secret).update(`${headerPart}.${payloadPart}`).digest();
    const actual = Buffer.from(signaturePart, "base64url");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      return { ok: false, error: "トークンの署名が正しくありません。" };
    }

    const claims = decodeSegment(payloadPart) as { email?: unknown; aud?: unknown; iat?: unknown; exp?: unknown };
    const now = Math.floor(Date.now() / 1000);
    if (claims.aud !== EMBED_AUDIENCE) return { ok: false, error: "トークンの宛先が不正です。" };
    if (typeof claims.exp !== "number" || typeof claims.iat !== "number") {
      return { ok: false, error: "トークンの有効期限がありません。" };
    }
    if (claims.exp < now) return { ok: false, error: "トークンの有効期限が切れています。もう一度開いてください。" };
    if (claims.exp - claims.iat > MAX_LIFETIME_SECONDS || claims.iat > now + 60) {
      return { ok: false, error: "トークンの有効期間が不正です。" };
    }
    if (typeof claims.email !== "string" || !claims.email.includes("@")) {
      return { ok: false, error: "トークンにメールアドレスがありません。" };
    }
    return { ok: true, email: claims.email.trim().toLowerCase() };
  } catch {
    return { ok: false, error: "トークンを読み取れませんでした。" };
  }
}
