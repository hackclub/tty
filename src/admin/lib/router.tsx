import * as React from "react"

type Location = { path: string; search: URLSearchParams }

const BASE = "/admin"

function read(): Location {
  const raw = window.location.pathname.replace(/\/+$/, "")
  const path = raw.startsWith(BASE) ? raw.slice(BASE.length) || "/" : "/"
  return { path, search: new URLSearchParams(window.location.search) }
}

const RouterContext = React.createContext<Location>({ path: "/", search: new URLSearchParams() })

export function href(to: string) {
  return to === "/" ? BASE : `${BASE}${to}`
}

export function navigate(to: string, { replace = false } = {}) {
  const target = href(to)
  if (target === window.location.pathname + window.location.search) return
  window.history[replace ? "replaceState" : "pushState"](null, "", target)
  window.dispatchEvent(new PopStateEvent("popstate"))
  if (!replace) window.scrollTo(0, 0)
}

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = React.useState(read)
  React.useEffect(() => {
    const update = () => setLocation(read())
    window.addEventListener("popstate", update)
    return () => window.removeEventListener("popstate", update)
  }, [])
  return <RouterContext.Provider value={location}>{children}</RouterContext.Provider>
}

export function useLocation() {
  return React.useContext(RouterContext)
}

export function useQueryState(key: string, fallback = ""): [string, (value: string) => void] {
  const { path, search } = useLocation()
  const value = search.get(key) ?? fallback
  const set = React.useCallback(
    (next: string) => {
      const params = new URLSearchParams(window.location.search)
      if (next && next !== fallback) params.set(key, next)
      else params.delete(key)
      if (key !== "offset") params.delete("offset")
      const text = params.toString()
      navigate(`${path}${text ? `?${text}` : ""}`, { replace: true })
    },
    [key, fallback, path],
  )
  return [value, set]
}

type LinkProps = Omit<React.ComponentProps<"a">, "href"> & { to: string }

export function Link({ to, onClick, ...props }: LinkProps) {
  return (
    <a
      href={href(to)}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(to)
      }}
      {...props}
    />
  )
}
