import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, NavLink, Route, Routes, useLocation } from "react-router-dom";
import "./styles.css";
import { SessionProvider, useSession } from "./session";
import { Logo, Omnibox } from "./components/bits";
import { Home } from "./pages/Home";
import { Search } from "./pages/Search";
import { Product } from "./pages/Product";
import { RequestPage } from "./pages/Request";
import { Watchlists, WatchlistPage } from "./pages/Watchlists";
import { Tracking } from "./pages/Tracking";
import { Notifications } from "./pages/Notifications";
import { Account, AuthPage } from "./pages/Account";

function Header() {
  const { user, unread } = useSession();
  const loc = useLocation();
  return (
    <header className="header">
      <a className="skip" href="#content">Skip to content</a>
      <div className="container header-inner">
        <Logo />
        <Omnibox compact key={loc.pathname + loc.search} />
        <nav className="nav" aria-label="Primary">
          <NavLink to="/watchlists">Watchlists</NavLink>
          <NavLink to="/deals">Deals</NavLink>
          {user ? (
            <>
              <NavLink to="/tracking">Tracking</NavLink>
              <NavLink to="/notifications" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}>
                Alerts{unread > 0 && <span className="badge-count">{unread}</span>}
              </NavLink>
              <NavLink to="/account">Account</NavLink>
            </>
          ) : (
            <NavLink to="/signin">Sign in</NavLink>
          )}
        </nav>
      </div>
    </header>
  );
}

function App() {
  return (
    <>
      <Header />
      <main id="content" className="container" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/deals" element={<Home dealsOnly />} />
          <Route path="/search" element={<Search />} />
          <Route path="/p/:id" element={<Product />} />
          <Route path="/r/:id" element={<RequestPage />} />
          <Route path="/watchlists" element={<Watchlists />} />
          <Route path="/watchlists/:id" element={<WatchlistPage />} />
          <Route path="/tracking" element={<Tracking />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/account" element={<Account />} />
          <Route path="/signin" element={<AuthPage mode="signin" />} />
          <Route path="/signup" element={<AuthPage mode="signup" />} />
          <Route path="*" element={<div className="empty">Page not found.</div>} />
        </Routes>
      </main>
      <footer className="site-footer">
        Prices from retailer storefronts, the Steam store and the{" "}
        <a href="https://www.cheapshark.com" target="_blank" rel="noreferrer">CheapShark</a> API (PC game stores; those deal links go through
        CheapShark). DealWatch earns nothing from these links.
      </footer>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <App />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
