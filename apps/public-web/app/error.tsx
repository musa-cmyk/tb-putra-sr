'use client';

export default function PublicError({
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <main id="konten" className="container">
      <section role="alert" aria-labelledby="public-load-error">
        <h1 id="public-load-error">Informasi toko belum dapat dimuat</h1>
        <p>Silakan coba lagi dalam beberapa saat.</p>
        <button className="button" type="button" onClick={() => retry()}>
          Coba lagi
        </button>
      </section>
    </main>
  );
}
