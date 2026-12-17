import type { Metadata } from "next";
import Link from "next/link";
import { getPlatform } from "@/services/platform";
import BrandLogo from "@/components/layout/BrandLogo";

export const metadata: Metadata = { title: "Terms & privacy" };
export default async function Terms() {
  const { website } = await getPlatform();
  return <main id="main" className="site-width section-inner">
    <div className="narrow stack"><BrandLogo name={website.name} /><article className="panel stack">
      <h1>Terms of use and data handling</h1>
      {website.terms ? <section className="stack"><h2>Terms and conditions</h2><p className="whitespace-pre-wrap">{website.terms}</p></section> : <><h2>Use of CommentIQ</h2>
      <p className="leading-copy">Use CommentIQ to analyze YouTube videos and comments available through the YouTube Data API. Use reports and exports responsibly, with respect for the people whose comments appear in them. Review the original comments when using AI-generated insights to make decisions.</p>
      <h2>Account and guest data</h2>
      <p className="leading-copy">CommentIQ stores account information, analyses, and bookmarks to provide the workspace. A signed browser cookie links guest usage and guest analyses to your session. Signing in can transfer those analyses to your account.</p>
      <h2>Video data and AI</h2>
      <p className="leading-copy">CommentIQ obtains public video and comment data from YouTube and sends comment text and identifiers to OpenRouter for classification and summaries. You can delete analyses from your account history.</p></>}
      {website.privacy && <><h2>Privacy policy</h2><p className="whitespace-pre-wrap">{website.privacy}</p></>}
      {website.refund && <><h2>Refund policy</h2><p className="whitespace-pre-wrap">{website.refund}</p></>}
      <Link className="text-link w-fit" href="/">Return home</Link>
    </article></div>
  </main>;
}
