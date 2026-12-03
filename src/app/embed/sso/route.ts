import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { verifyEmbedToken } from "@/lib/embedSso";

// 別のWebアプリに埋め込むときの自動ログイン。
// 別アプリが署名したトークン（OPのメールアドレス入り）を確認し、そのOPとしてログインさせてから、埋め込み用のダッシュボードへ移す。
// 管理者のアカウントは、この方法ではログインできない（鍵が漏れたときに管理者になりすまされないようにするため）。
function deny(message: string, status: number) {
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ログインできません</title></head><body style="font-family:sans-serif;padding:24px;color:#334155"><p>${message}</p></body></html>`;
  return new NextResponse(html, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

export async function GET(request: NextRequest) {
  const verified = verifyEmbedToken(request.nextUrl.searchParams.get("token") ?? "");
  if (!verified.ok) return deny(verified.error, 401);

  // メールアドレスから、このアプリのログインアカウントを探す
  const admin = createAdminClient();
  let user: { id: string; email?: string } | null = null;
  for (let page = 1; page <= 20 && !user; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) return deny("アカウントを確認できませんでした。", 500);
    user = data.users.find((u) => u.email?.toLowerCase() === verified.email) ?? null;
    if (data.users.length < 200) break;
  }
  if (!user?.email) return deny("このメールアドレスのアカウントが、案件・売上管理に登録されていません。", 403);

  // パスワードなしでログインさせるための、1回だけ使えるリンクの中身を作り、すぐにセッションにする
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email: user.email });
  if (linkError || !link.properties?.hashed_token) return deny("ログインを準備できませんでした。", 500);

  const supabase = await createClient();
  const { error: otpError } = await supabase.auth.verifyOtp({
    token_hash: link.properties.hashed_token,
    type: "magiclink",
  });
  if (otpError) return deny("ログインできませんでした。", 500);

  // 管理者は、この方法ではログインさせない
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || profile.role === "admin") {
    await supabase.auth.signOut();
    return deny("このアカウントは、埋め込みの自動ログインを使えません。", 403);
  }

  return NextResponse.redirect(new URL("/embed/dashboard", request.url));
}
