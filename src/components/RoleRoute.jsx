import PropTypes from "prop-types";
import { Navigate, Route, Routes } from "react-router-dom";
import { usePermissions } from "../contexts/usePermissions";

// Les routes interdites ne sont jamais montées, même avec une URL directe.
export default function RoleRoute({ pages, location }) {
  const { can } = usePermissions();
  const allowed = pages.filter(({ permission }) => can(permission));
  if (!allowed.length) {
    return (
      <section role="alert" className="p-6 text-biblio-text">
        <h1 className="text-xl font-semibold">Aucune rubrique accessible</h1>
        <p className="mt-2">Demandez à un super administrateur de vérifier vos permissions.</p>
      </section>
    );
  }
  return (
    <Routes location={location}>
      {allowed.map(({ path, page: Page }) => <Route key={path} path={path} element={<Page />} />)}
      <Route path="*" element={<Navigate to={allowed[0].path} replace />} />
    </Routes>
  );
}

if (import.meta.env.DEV) {
  RoleRoute.propTypes = {
    pages: PropTypes.arrayOf(PropTypes.shape({
      path: PropTypes.string.isRequired,
      permission: PropTypes.string.isRequired,
      page: PropTypes.elementType.isRequired,
    })).isRequired,
    location: PropTypes.object.isRequired,
  };
}
