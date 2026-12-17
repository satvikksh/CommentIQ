import Link from "next/link";
import Image from "next/image";

export default function BrandLogo({ name = "CommentIQ" }: { name?: string }) {
  return <Link href="/" className="brand">
    <Image
      src="/commentiq-icon.png"
      className="brand-icon"
      alt=""
      width={36}
      height={36}
      sizes="(max-width: 670px) 32px, 36px"
      loading="eager"
    />
    <span>{name}</span>
  </Link>;
}
