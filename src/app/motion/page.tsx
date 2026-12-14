import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MotionLab } from "./lab";

export const metadata: Metadata = {
  title: "Motion lab",
  robots: { index: false, follow: false },
};

/** Every micro-interaction on one page, to try them. Not on the live site. */
export default function Page() {
  if (process.env.VERCEL_ENV === "production") notFound();
  return <MotionLab />;
}
