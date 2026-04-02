/**
 * Router.  No auth wrapper — frontend-only local play.  When the
 * server phase lands, a `RequireSeat` gate around `/game/:id` will
 * slot in the same way chess's `RequireAuth` does.
 */

import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { PlayPage } from "./pages/PlayPage";
import { VariantEditorPage } from "./pages/VariantEditorPage";
import { VariantListPage } from "./pages/VariantListPage";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<PlayPage />} />
        <Route path="/variants" element={<VariantListPage />} />
        <Route path="/editor" element={<VariantEditorPage />} />
        <Route path="/editor/:variantId" element={<VariantEditorPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
