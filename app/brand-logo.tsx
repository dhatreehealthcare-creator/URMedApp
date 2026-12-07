import Image from "next/image";

export function BrandLogo({ reversed = false, onDark = false }: { reversed?: boolean; onDark?: boolean }) {
  return (
    <Image
      alt="Medby"
      className="brand-logo"
      height={148}
      src={reversed ? "/medby-reversed-white.svg" : onDark ? "/medby-on-dark.svg" : "/medby-primary.svg"}
      unoptimized
      width={640}
    />
  );
}
