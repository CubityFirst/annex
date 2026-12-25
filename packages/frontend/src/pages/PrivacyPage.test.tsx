import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PrivacyPage } from "./PrivacyPage";

const renderPage = () => render(<MemoryRouter initialEntries={["/privacy"]}><PrivacyPage /></MemoryRouter>);

beforeEach(() => {
  window.localStorage.clear();
});

describe("PrivacyPage", () => {
  it("shows the logged-out nav (sign in + get started) when no token is present", () => {
    renderPage();
    expect(screen.getByRole("link", { name: /sign in/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /get started/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /go to dashboard/i })).not.toBeInTheDocument();
  });

  it("shows the dashboard CTA when a token is present", () => {
    window.localStorage.setItem("token", "jwt-abc");
    renderPage();
    expect(screen.getByRole("link", { name: /go to dashboard/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^sign in$/i })).not.toBeInTheDocument();
  });

  it("links out to Stripe's privacy policy", () => {
    renderPage();
    const stripe = screen.getByRole("link", { name: /stripe\.com\/privacy/i });
    expect(stripe).toHaveAttribute("href", "https://stripe.com/privacy");
  });
});
