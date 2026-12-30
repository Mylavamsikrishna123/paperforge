import { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfHighlightTarget {
  page: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  seq: number;
}

export interface PdfViewerProps {
  pdfUrl: string;
  projectRoot?: string;
  synctexAvailable: boolean;
  highlight: PdfHighlightTarget | null;
  onPageClick: (page: number, xPt: number, yPt: number) => void;
}

interface PageSize {
  widthPt: number;
  heightPt: number;
}

function getZoomStorageKey(projectRoot?: string): string {
  return `paperforge.pdfZoom:${projectRoot || "default"}`;
}

function loadSavedZoom(projectRoot?: string): number {
  try {
    const raw = window.localStorage.getItem(getZoomStorageKey(projectRoot));
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed >= 0.6 && parsed <= 2.2) {
      return Number(parsed.toFixed(2));
    }
  } catch {
    // Ignore localStorage restrictions
  }
  return 1.1;
}

/**
 * Renders multi-page compiled PDFs onto HiDPI Canvas elements with click-to-source and forward-SyncTeX highlight overlays.
 */
export function PdfViewer({ pdfUrl, projectRoot, synctexAvailable, highlight, onPageClick }: PdfViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const wrapperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [zoom, setZoom] = useState(() => loadSavedZoom(projectRoot));
  const [currentPage, setCurrentPage] = useState(1);
  const [loadedDoc, setLoadedDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageSizes, setPageSizes] = useState<PageSize[]>([]);
  const [renderErr, setRenderErr] = useState<string | null>(null);
  const [activeFlash, setActiveFlash] = useState<PdfHighlightTarget | null>(null);
  const onPageClickRef = useRef(onPageClick);
  onPageClickRef.current = onPageClick;
  const prevZoomRef = useRef(zoom);

  useEffect(() => {
    setZoom(loadSavedZoom(projectRoot));
  }, [projectRoot]);

  const updateZoom = (next: number) => {
    const clamped = Math.min(2.2, Math.max(0.6, Number(next.toFixed(2))));
    setZoom(clamped);
    try {
      window.localStorage.setItem(getZoomStorageKey(projectRoot), String(clamped));
    } catch {
      // Ignore localStorage restrictions
    }
  };

  // 1. Load PDF document and compute logical page sizes
  useEffect(() => {
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setLoadedDoc(null);

    (async () => {
      try {
        setRenderErr(null);
        loadingTask = pdfjsLib.getDocument({ url: pdfUrl });
        const doc = await loadingTask.promise;
        if (cancelled) {
          return;
        }

        const sizes: PageSize[] = [];
        for (let p = 1; p <= doc.numPages; p++) {
          const page = await doc.getPage(p);
          if (cancelled) {
            return;
          }
          const vp1 = page.getViewport({ scale: 1 });
          sizes.push({ widthPt: vp1.width, heightPt: vp1.height });
        }
        setPageSizes(sizes);
        setLoadedDoc(doc);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : "Failed to render PDF preview";
        if (!/cancelled/i.test(msg)) {
          setRenderErr(msg);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [pdfUrl]);

  // 2. Render canvases after React commits page wrappers for the loaded document & zoom
  useEffect(() => {
    if (!loadedDoc || pageSizes.length === 0) return;
    let cancelled = false;
    const renderTasks: Array<{ cancel: () => void }> = [];
    const prevScrollTop = scrollRef.current?.scrollTop ?? 0;
    const prevScrollLeft = scrollRef.current?.scrollLeft ?? 0;
    const prevZoom = prevZoomRef.current;
    prevZoomRef.current = zoom;

    if (scrollRef.current && (prevScrollTop > 0 || prevScrollLeft > 0)) {
      const scaleFactor = prevZoom > 0 && prevZoom !== zoom ? zoom / prevZoom : 1;
      scrollRef.current.scrollTop = Math.round(prevScrollTop * scaleFactor);
      scrollRef.current.scrollLeft = Math.round(prevScrollLeft * scaleFactor);
    }

    (async () => {
      try {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        for (let p = 1; p <= loadedDoc.numPages; p++) {
          if (cancelled) return;
          const canvas = canvasRefs.current.get(p);
          if (!canvas) continue;
          const page = await loadedDoc.getPage(p);
          if (cancelled) return;

          const cssViewport = page.getViewport({ scale: zoom });
          const renderViewport = page.getViewport({ scale: zoom * dpr });
          canvas.width = Math.floor(renderViewport.width);
          canvas.height = Math.floor(renderViewport.height);
          canvas.style.width = `${cssViewport.width}px`;
          canvas.style.height = `${cssViewport.height}px`;

          const ctx = canvas.getContext("2d");
          if (!ctx) continue;
          const task = page.render({ canvas, canvasContext: ctx, viewport: renderViewport });
          renderTasks.push(task);
          await task.promise;
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : "Failed to render PDF preview";
        if (!/cancelled/i.test(msg)) {
          setRenderErr(msg);
        }
      }
    })();

    return () => {
      cancelled = true;
      for (const task of renderTasks) {
        try {
          task.cancel();
        } catch {
          // Ignore already completed render tasks
        }
      }
    };
  }, [loadedDoc, pageSizes, zoom]);

  // Scroll smoothly to forward-SyncTeX target and show transient highlight box
  useEffect(() => {
    if (!highlight) return;
    setActiveFlash(highlight);
    const wrapper = wrapperRefs.current.get(highlight.page);
    const container = scrollRef.current;
    const size = pageSizes[highlight.page - 1];
    if (wrapper && container && size) {
      const targetOffsetInPage = (highlight.yPt / size.heightPt) * wrapper.clientHeight;
      const top = Math.max(0, wrapper.offsetTop + targetOffsetInPage - container.clientHeight * 0.35);
      container.scrollTo({ top, behavior: "smooth" });
    }
    const timer = window.setTimeout(() => setActiveFlash(null), 2600);
    return () => window.clearTimeout(timer);
  }, [highlight, pageSizes]);

  const handleScroll = () => {
    const container = scrollRef.current;
    if (!container || pageSizes.length === 0) return;
    const viewportMid = container.scrollTop + container.clientHeight / 2;
    let bestPage = 1;
    let bestDist = Infinity;
    for (let p = 1; p <= pageSizes.length; p++) {
      const wrapper = wrapperRefs.current.get(p);
      if (!wrapper) continue;
      const mid = wrapper.offsetTop + wrapper.offsetHeight / 2;
      const dist = Math.abs(mid - viewportMid);
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = p;
      }
    }
    setCurrentPage(bestPage);
  };

  if (renderErr) {
    return (
      <div className="preview-placeholder">
        <div className="notice-box notice-error">
          <h3>PDF Render Error</h3>
          <p>{renderErr}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="pdf-canvas-shell">
      <div className="pdf-toolbar">
        <span className="pdf-page-count">
          {pageSizes.length > 0 ? `Page ${Math.min(currentPage, pageSizes.length)} / ${pageSizes.length}` : "0 pages"}
          {synctexAvailable ? " • Click PDF -> Source" : ""}
        </span>
        <div className="pdf-zoom-controls">
          <button
            type="button"
            className="file-tree-add-btn"
            onClick={() => updateZoom(zoom - 0.15)}
            aria-label="Zoom out PDF"
          >
            -
          </button>
          <span className="pdf-zoom-label">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="file-tree-add-btn"
            onClick={() => updateZoom(zoom + 0.15)}
            aria-label="Zoom in PDF"
          >
            +
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="pdf-scroll-area" role="region" aria-label="PDF pages" onScroll={handleScroll}>
        {pageSizes.map((size, idx) => {
          const pageNum = idx + 1;
          const flash = activeFlash && activeFlash.page === pageNum ? activeFlash : null;
          return (
            <div
              key={pageNum}
              data-page={pageNum}
              ref={(el) => {
                if (el) wrapperRefs.current.set(pageNum, el);
                else wrapperRefs.current.delete(pageNum);
              }}
              className={`pdf-page-wrapper ${synctexAvailable ? "synctex-clickable" : ""}`}
              style={{
                width: `${size.widthPt * zoom}px`,
                height: `${size.heightPt * zoom}px`,
              }}
              onClick={(e) => {
                if (!synctexAvailable) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const xPt = ((e.clientX - rect.left) / rect.width) * size.widthPt;
                const yPt = ((e.clientY - rect.top) / rect.height) * size.heightPt;
                onPageClickRef.current(pageNum, xPt, yPt);
              }}
              title={synctexAvailable ? `Page ${pageNum} — click to jump to source` : `Page ${pageNum}`}
            >
              <canvas
                ref={(el) => {
                  if (el) canvasRefs.current.set(pageNum, el);
                  else canvasRefs.current.delete(pageNum);
                }}
              />
              {flash && (
                <div
                  className="synctex-highlight"
                  style={{
                    left: `${(flash.xPt / size.widthPt) * 100}%`,
                    top: `${(flash.yPt / size.heightPt) * 100}%`,
                    width: `${Math.max(4, (flash.widthPt / size.widthPt) * 100)}%`,
                    height: `${Math.max(1.5, (flash.heightPt / size.heightPt) * 100)}%`,
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
