import Link from 'next/link';

export default function NotFound() {
  return (
    <main id="main" className="flex-1 flex items-center justify-center p-6 bg-slate-950">
      <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center">
        <p className="text-4xl font-black text-cyan-400">404</p>
        <h1 className="text-lg font-bold text-white mt-1">Page not found</h1>
        <p className="text-sm text-slate-300 mt-1.5">That page does not exist. Check the link or return to the lobby.</p>
        <Link href="/" className="inline-flex mt-5 px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-sm font-bold">Back to lobby</Link>
      </div>
    </main>
  );
}
