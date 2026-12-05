import Image from "next/image";

export function BrandLogo({ reversed = false }: { reversed?: boolean }) {
  return (
    <Image
      alt="Medby"
      className="brand-logo"
      height={148}
      src={reversed ? "/medby-reversed-white.svg" : "/medby-primary.svg"}
      unoptimized
      width={640}
    />
  );
}
