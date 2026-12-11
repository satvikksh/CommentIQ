import Link from "next/link";
import { AudioLines } from "lucide-react";

export default function Brand({ name = "CommentIQ" }: { name?: string }) {
  return <Link href="/" className="brand">
    <span className="brand-icon"><AudioLines size={19} aria-hidden="true" /></span>
    <span>{name === "CommentIQ" ? <>Comment<span className="brand-iq">IQ</span></> : name}</span>
  </Link>;
}
