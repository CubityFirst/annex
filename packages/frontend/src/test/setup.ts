// The DOM stubs only apply (and only load) where there is a DOM.
if (typeof window !== "undefined") await import("./setup.dom");

export {};
