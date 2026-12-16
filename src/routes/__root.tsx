import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { AuthProvider } from "@/lib/auth/provider";
import { PreviewHostBridge } from "@/components/preview-host-bridge";
import appCss from "../styles.css?url";

const APP_NAME = "Mission Control";

const themeBoot = `try{var r=localStorage.getItem("mc-prefs");var t="dark";if(r){var j=JSON.parse(r);t=(j.state&&j.state.theme)==="light"?"light":"dark";}document.documentElement.dataset.theme=t;}catch(e){}var n=false;try{n=matchMedia("(max-width: 1023.98px) and (pointer: coarse)").matches;}catch(e){}try{var s=localStorage.getItem("mc-sidebar-collapsed");if(s==="1"||s==="0")n=s==="1";}catch(e){}document.documentElement.dataset.sidebar=n?"narrow":"wide";try{if(window.self!==window.top){if(/[?&]embed=1/.test(location.search))sessionStorage.setItem("mc-embed","1");if(sessionStorage.getItem("mc-embed")==="1"){var d=document.documentElement;d.dataset.embed="1";d.dataset.theme="dark";addEventListener("keydown",function(e){if(e.key==="Escape")parent.postMessage({mcTablet:"close"},location.origin);if((e.key==="t"||e.key==="T")&&e.altKey)parent.postMessage({mcTablet:"toggle"},location.origin);});}}}catch(e){}`;

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: APP_NAME },
      { name: "description", content: "Private command centre for your machines, AI tools and businesses. Demonstration data is always labelled." },
      { name: "theme-color", content: "#f5f1e8" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/__grok/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/__grok/icon-180.png" },
    ],
  }),
  component: () => (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <script dangerouslySetInnerHTML={{ __html: themeBoot }} />
        <PreviewHostBridge />
        <AuthProvider>
          <Outlet />
        </AuthProvider>
        <Scripts />
      </body>
    </html>
  ),
});
