import Link from 'next/link';

export default function Home() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Used cooking oil, collected and traded with a full record</h1>
      <p className="muted max-w-2xl">
        COSMY UCO Exchange connects verified generators, approved aggregators and verified buyers. Collections are confirmed by
        both sides, inventory is traceable to its source, and every deal is a versioned DealPass.
      </p>
      <div className="grid gap-4 sm:grid-cols-3">
        {[
          ['Generators', 'Restaurants, hotels and caterers request pickups and confirm what was collected.'],
          ['Aggregators', 'Approved collectors manage collections, lots and offers.'],
          ['Buyers', 'Verified buyers negotiate DealPasses and settle directly with the seller.'],
        ].map(([t, d]) => (
          <div key={t} className="card">
            <h2 className="font-semibold">{t}</h2>
            <p className="muted mt-2 text-sm">{d}</p>
          </div>
        ))}
      </div>
      <p className="text-sm muted">
        Offline settlement: payments for oil happen directly between buyer and seller. COSMY does not process or hold these funds.
      </p>
      <div className="flex gap-3">
        <Link className="btn" href="/register">Create an account</Link>
        <Link className="btn" style={{ background: 'transparent', color: 'var(--brand)', border: '1px solid var(--brand)' }} href="/login">Sign in</Link>
      </div>
    </div>
  );
}
