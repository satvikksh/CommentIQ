export default function Loading() {
  return <main id="main" className="site-width loading-page" aria-busy="true" aria-label="Loading">
    <div className="skeleton h-10 w-48" /><div className="skeleton h-6 w-72 max-w-full" />
    <div className="skeleton h-72 w-full" />
  </main>;
}
