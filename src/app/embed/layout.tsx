// 別のWebアプリに埋め込むための画面。ヘッダーやメニューは出さず、中身だけを表示する
export default function EmbedLayout({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto w-full max-w-[1800px] flex-1 px-4 py-4 sm:px-6">{children}</main>;
}
