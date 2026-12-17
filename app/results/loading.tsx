import BrandLogo from "@/components/layout/BrandLogo";

export default function Loading() {
  return <main id="main" className="site-width loading-page" aria-busy="true" aria-label="Loading">
    <BrandLogo />
    <div className="skeleton h-6 w-72 max-w-full" />
    <div className="skeleton h-72 w-full" />
  </main>;
}
