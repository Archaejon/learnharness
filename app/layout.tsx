import type { Metadata } from "next";
import { Cinzel, Cormorant_Garamond, EB_Garamond, JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import "./skins/arcana.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import HoldBanner from "@/components/hold-banner";
import { PluginsProvider } from "@/components/plugins";
import { readThemeBoot } from "@/src/server";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });
// The Arcana skin's faces (app/skins/arcana.css). Not preloaded: only a skinned
// theme uses them, so other themes never fetch them.
const garamond = EB_Garamond({ subsets: ["latin", "latin-ext", "greek"], variable: "--font-garamond", preload: false });
const cormorant = Cormorant_Garamond({ subsets: ["latin", "latin-ext"], weight: ["500", "600", "700"], variable: "--font-cormorant", preload: false });
const cinzel = Cinzel({ subsets: ["latin"], variable: "--font-cinzel", preload: false });

export const metadata: Metadata = {
	title: "Learning Harness",
	description: "A teacher agent with a memory — sessions, quizzes, and a knowledge graph of what you know.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// The theme is server-rendered — its class AND its color variables —
	// so no first frame ever shows the wrong theme. connection(): the
	// record and the theme files are per-machine disk state — without it a
	// prerendered route (settings) would bake the BUILD machine's record.
	await connection();
	const { appearance, theme, vars } = readThemeBoot();
	return (
		<html
			lang="en"
			className={`${theme.mode} ${ui.variable} ${prose.variable} ${garamond.variable} ${cormorant.variable} ${cinzel.variable}`}
			data-skin={theme.skin}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<body className="min-h-dvh antialiased">
			{/* Before hydration: hold the sidebar at its stored state so a reload
			    does not paint it closed first (components/sidebar.tsx releases it).
			    Mirrors the sidebar's own rule: open unless stored "0", and never
			    in a narrow desktop window. */}
			<script dangerouslySetInnerHTML={{ __html: `try{if(localStorage.getItem("lh:sidebar-open")!=="0"&&(!window.lh||innerWidth>=928))document.documentElement.dataset.lhSidebar="open"}catch(e){}` }} />
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
							</ActivityProvider>
							{/* Host hold (e.g. GitHub Sync): changes paused, with Cancel. */}
							<HoldBanner />
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
		</body>
		</html>
	);
}
