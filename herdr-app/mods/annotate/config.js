// Settings of the annotate mod. No Herdr imports, so Node can test this file.

// How many recent replies the message picker offers, newest first.
// Herdr Annotate's default ([last] pick = 25).
export const PICK = 25;

// pi inside a container is listed in a personal file, not here, because the
// machine and container names are yours:
//
//   ~/.config/herdr-app/annotate.json
//   { "containers": [{ "machine": "my-server", "service": "ai-dev", "container": "ai-dev" }] }
//
// A terminal whose foreground program is `docker ... exec ... <service> ...` on
// `machine` has its session read with `docker exec <container> node ...` on that
// machine. `machine` is null for this computer.
export const CONFIG_FILE = "annotate.json";

/**
 * The container list from the text of annotate.json; [] when there is no file.
 * @param {string|null} text
 * @returns {{ machine: string|null, service: string, container: string }[]}
 */
export function parseContainers(text) {
  if (text == null || !text.trim()) return [];
  let cfg;
  try {
    cfg = JSON.parse(text);
  } catch (err) {
    throw new Error(`${CONFIG_FILE} is not valid JSON: ${err.message}`);
  }
  const list = cfg?.containers ?? [];
  if (!Array.isArray(list)) throw new Error(`${CONFIG_FILE}: "containers" must be a list`);
  return list.map((c, i) => {
    if (!c || typeof c.service !== "string" || typeof c.container !== "string") {
      throw new Error(`${CONFIG_FILE}: containers[${i}] needs "service" and "container"`);
    }
    return { machine: c.machine ?? null, service: c.service, container: c.container };
  });
}

/** The container entry for a `docker ... exec` foreground program, or undefined. */
export function findContainer(containers, machine, argv) {
  return containers.find((c) => (c.machine ?? null) === (machine ?? null) && argv.includes(c.service));
}
