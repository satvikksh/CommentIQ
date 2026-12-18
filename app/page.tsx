import Link from "next/link";
import { ArrowRight, BarChart3, Bookmark, Download, ListFilter, MessageSquareText, UsersRound, Video } from "lucide-react";
import Navbar from "@/components/layout/Navbar";
import { activeAnnouncements, getPlatform } from "@/services/platform";
import { getServerUser } from "@/lib/auth/server";
import { getWallet } from "@/services/token-wallet";
import Announcements from "@/components/layout/Announcements";
import Footer from "@/components/layout/Footer";
import AnalysisForm from "@/components/analysis/AnalysisForm";
import { getInitialTheme } from "@/lib/server-theme";

const features = [
  { icon: ListFilter, title: "Go straight to the relevant comments", description: "Filter by primary category and sentiment separately. Find a specific author or search the discussion by keyword." },
  { icon: BarChart3, title: "See what the audience thinks", description: "Read an AI summary, check the sentiment breakdown, and see how much of the fetched discussion was classified." },
  { icon: Bookmark, title: "Keep feedback you can act on", description: "Save analyses and bookmark individual comments for your next edit, product decision, or content planning session." },
  { icon: Download, title: "Bring the evidence with you", description: "Export your current filter or the full report in CSV, JSON, or PDF." },
  { icon: Video, title: "Analyze public videos", description: "Use links from YouTube Shorts, livestream archives, and standard uploads." },
  { icon: UsersRound, title: "Read the original discussion", description: "See the original text, author, date, likes, and replies where YouTube makes them available." },
];
const steps = [
  { title: "Add a video", description: "Paste a public YouTube link and choose how many comments to analyze." },
  { title: "Follow the analysis", description: "Watch comments arrive and see each batch finish in the progress view." },
  { title: "Explore your results", description: "Move from an audience overview to the individual comments behind it." },
];
const faq = [
  ["Can I start without an account?", "Yes. You get five successful analyses as a guest. Create an account to keep a personal history, save reports, and bookmark comments."],
  ["How do category and sentiment differ?", "A category describes the comment’s purpose. A comment can request a tutorial and still express a positive sentiment."],
  ["What if a comment can’t be classified?", "You’ll find its original text and metadata in the explorer. The report shows how many comments were classified and includes an Unclassified filter."],
  ["Can I analyze a private video?", "CommentIQ works with public video and comment data available through YouTube. Private videos and videos with disabled comments may be unavailable."],
  ["What can I export?", "Download the actual comments with the selected search, category, sentiment, and sorting, or export the entire report."],
];

export default async function Home() {
  const [theme, settings, user] = await Promise.all([getInitialTheme(), getPlatform(), getServerUser()]);
  const { website, guest } = settings;
  const announcements = await activeAnnouncements("home", user?.id, user ? (await getWallet(user.id)).availableBalance : undefined);
  const questions = website.faq.length ? website.faq.map(({ question, answer }) => [question, answer]) :
    faq.map(([question, answer], index) => [question, index !== 0 ? answer : settings.features.guest ?
      "Guests can complete " + guest.attempts + " free analyses. Sign in to save analyses to your account." : "Sign in to start an analysis."]);
  return <>
    <Navbar theme={theme} registration={settings.features.registration} name={website.name} />
    <main id="main">
      {!!announcements.length && <div className="site-width mt-4"><Announcements rows={announcements} /></div>}
      <section className="site-width hero-grid">
        <div className="stack hero-copy">
          <span className="kicker">YouTube comment analysis</span>
          <h1>{website.hero || <>Make sense of your <span className="accent-text">comment section.</span></>}</h1>
          <p className="leading-copy">{website.subtitle || "Find the questions, feedback, and ideas buried in a YouTube video’s comments. See the patterns and read the comments behind them."}</p>
          <AnalysisForm compact cta={website.cta} />
        </div>
        <div className="preview-viz" aria-label="Analysis dashboard preview">
          <div className="preview-card">
            <div className="preview-title"><span className="preview-icon"><Video size={17} /></span> YouTube discussion</div>
            <p className="meta-line">Original comments · Author details · Engagement</p>
          </div>
          <div className="preview-card">
            <span className="preview-connector" aria-hidden="true" />
            <div className="preview-title"><span className="preview-icon"><MessageSquareText size={17} /></span> Comment explorer</div>
            <div className="flex flex-wrap gap-2"><span className="pill questions">Questions</span><span className="pill feedback">Feedback</span><span className="pill requests">Requests</span><span className="pill spam">Spam</span></div>
          </div>
          <div className="preview-card">
            <span className="preview-connector" aria-hidden="true" />
            <div className="preview-title"><span className="preview-icon"><BarChart3 size={17} /></span> Audience sentiment</div>
            <div className="flex flex-wrap gap-2"><span className="pill positive">Positive</span><span className="pill neutral">Neutral</span><span className="pill negative">Negative</span></div>
          </div>
        </div>
      </section>
      <section className="section-band" id="features">
        <div className="site-width section-inner">
          <h2>From comment threads to clear next steps</h2>
          <div className="feature-grid">{features.map(({ icon: Icon, title, description }) => <article className="feature" key={title}>
            <Icon size={21} aria-hidden="true" /><h3>{title}</h3><p>{description}</p>
          </article>)}</div>
        </div>
      </section>
      <section className="site-width section-inner" id="how-it-works">
        <h2>How it works</h2>
        <ol className="feature-grid">{steps.map(({ title, description }, index) => <li className="feature" key={title}>
          <h3><span className="accent-text">{index + 1}.</span> {title}</h3><p>{description}</p>
        </li>)}</ol>
      </section>
      <section className="section-band" id="faq">
        <div className="faq section-inner">
          <h2 className="mb-4">Frequently asked questions</h2>
          {questions.map(([question, answer]) => <details key={question}><summary>{question}</summary><p>{answer}</p></details>)}
        </div>
      </section>
      <section className="site-width section-inner cta-strip"><h2>Explore your next video</h2><Link className="button primary" href="/analyze">{website.cta || "Analyze a video"} <ArrowRight size={16} /></Link></section>
    </main>
    <Footer />
  </>;
}
