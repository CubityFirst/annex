import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { SiteFooter, SiteNav } from "@/components/SiteFooter";
import "./LandingPage.css";
import "./NotFound404.css";

interface Props {
  /** Situation-specific copy under the numeral. */
  subtitle: React.ReactNode;
  /** Primary CTA label, e.g. "Go home" / "Go back to Docs". */
  primaryLabel: string;
  /** Primary CTA target, an in-app route. */
  primaryHref: string;
  /** Also offer "Report a broken link" (an email to Annex). */
  reportLink?: boolean;
  /**
   * "site" wraps the page in the marketing nav + footer (the app's global
   * catch-all). "bare" (default) is the standalone page, for contexts where
   * Annex's own nav doesn't belong - custom-domain sites, public readers.
   */
  chrome?: "site" | "bare";
}

/**
 * Terminal-style 404 in the marketing family's look (same tokens as
 * LandingPage.css). Used for the global catch-all route and the public-reader
 * "no published document" state - same shell, swappable subtitle + CTA target.
 */
export function NotFound404({ subtitle, primaryLabel, primaryHref, reportLink, chrome = "bare" }: Props) {
  const withChrome = chrome === "site";
  return (
    <div className={`landing v404${withChrome ? " v404-site" : ""}`}>
      {withChrome && <SiteNav />}
      <main className="v404-stage">
        <div className="v404-grid" aria-hidden="true" />

        <div className="site-wrap v404-content">
          <div className="v404-numeral" role="heading" aria-level={1} aria-label="404 - page not found">
            <span aria-hidden="true">4</span>
            <span aria-hidden="true">0</span>
            <span aria-hidden="true">4</span>
            <span className="v404-cursor" aria-hidden="true">_</span>
          </div>

          <div className="v404-subtitle">{subtitle}</div>

          <div className="v404-cta">
            <Link to={primaryHref} className="l-btn-primary v404-btn">
              {primaryLabel} <ArrowRight size={16} aria-hidden="true" />
            </Link>
            {reportLink && (
              <a href="mailto:cubity@cubityfir.st?subject=Annex%20Broken%20Link" className="v404-link">
                Report a broken link
              </a>
            )}
          </div>
        </div>
      </main>
      {withChrome && <SiteFooter />}
    </div>
  );
}
