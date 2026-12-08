import Link from "next/link";
import { AudioLines } from "lucide-react";

export default function Brand() {
  return <Link href="/" className="brand">
    <span className="brand-icon"><AudioLines size={19} aria-hidden="true" /></span>
    <span>Comment<span className="brand-iq">IQ</span></span>
  </Link>;
}
