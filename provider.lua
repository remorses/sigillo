-- fnox Lua provider plugin for Remy Secrets (https://github.com/joeblew999/remy-secrets).
--
-- Declare in any repo's fnox.toml:
--
--   [plugins]
--   remy-secrets = "joeblew999/remy-secrets"
--
--   [providers.remy]
--   type = "lua"
--   plugin = "remy-secrets"
--   options = { url = "https://secrets.ubuntusoftware.net", project = "my-app", env = "production" }
--
--   [secrets]
--   API_KEY = { provider = "remy", value = "API_KEY" }
--
-- Token lookup order:
--   1. options.token (supports fnox `{ secret = "..." }` interpolation)
--   2. env var named by options.token_env
--   3. REMY_SECRETS_TOKEN
--   4. SIGILLO_TOKEN

local fnox = require("fnox")
local http = require("fnox.http")
local json = require("fnox.json")

local function trim_slash(s)
  return (s:gsub("/+$", ""))
end

local function encode_segment(s)
  return (tostring(s):gsub("([^%w%-_%.~])", function(c)
    return string.format("%%%02X", string.byte(c))
  end))
end

local function resolve_config(ctx)
  local opts = ctx.options or {}
  local url = opts.url or os.getenv("REMY_SECRETS_URL") or os.getenv("SIGILLO_URL")
  if not url or url == "" then
    error("remy-secrets: set options.url in fnox.toml (or REMY_SECRETS_URL)")
  end
  local project = opts.project or os.getenv("REMY_SECRETS_PROJECT")
  if not project or project == "" then
    error("remy-secrets: set options.project in fnox.toml (or REMY_SECRETS_PROJECT)")
  end
  local env_name = opts.env or opts.environment or os.getenv("REMY_SECRETS_ENV")
  if not env_name or env_name == "" then
    error("remy-secrets: set options.env in fnox.toml (or REMY_SECRETS_ENV)")
  end
  local token = opts.token
  if (not token or token == "") and opts.token_env and opts.token_env ~= "" then
    token = os.getenv(opts.token_env)
  end
  if not token or token == "" then
    token = os.getenv("REMY_SECRETS_TOKEN") or os.getenv("SIGILLO_TOKEN")
  end
  if not token or token == "" then
    fnox.auth_error("remy-secrets: set REMY_SECRETS_TOKEN (or options.token / options.token_env)")
  end
  local base = trim_slash(url)
    .. "/api/v0/projects/" .. encode_segment(project)
    .. "/environments/" .. encode_segment(env_name)
    .. "/secrets"
  return base, token
end

local function auth_headers(token, content_type)
  local headers = {
    ["Authorization"] = "Bearer " .. token,
    ["Accept"] = "application/json",
  }
  if content_type then
    headers["Content-Type"] = content_type
  end
  return headers
end

local function check_auth(resp, action)
  if resp.status == 401 or resp.status == 403 then
    fnox.auth_error("remy-secrets: unauthorized (" .. tostring(resp.status) .. ") during " .. action)
  end
end

return {
  get = function(ctx, ref)
    local base, token = resolve_config(ctx)
    local resp = http.get(base .. "/" .. encode_segment(ref), {
      headers = auth_headers(token),
    })
    check_auth(resp, "get " .. tostring(ref))
    if resp.status == 404 then
      return nil
    end
    if not resp.ok then
      error("remy-secrets: GET " .. tostring(ref) .. " failed with HTTP " .. tostring(resp.status) .. ": " .. tostring(resp.body))
    end
    local data = json.decode(resp.body)
    if type(data) == "table" and data.value ~= nil then
      return tostring(data.value)
    end
    return nil
  end,

  get_batch = function(ctx, refs)
    local base, token = resolve_config(ctx)
    local resp = http.get(base .. "/download?format=json", {
      headers = auth_headers(token),
    })
    check_auth(resp, "get_batch")
    if resp.status == 404 then
      return {}
    end
    if not resp.ok then
      error("remy-secrets: batch download failed with HTTP " .. tostring(resp.status) .. ": " .. tostring(resp.body))
    end
    local all = json.decode(resp.body)
    if type(all) ~= "table" then
      error("remy-secrets: unexpected JSON response from download endpoint")
    end
    local out = {}
    for _, ref in ipairs(refs) do
      if all[ref] ~= nil then
        out[ref] = tostring(all[ref])
      end
    end
    return out
  end,

  put = function(ctx, key, value)
    local base, token = resolve_config(ctx)
    local payload = json.encode({ name = key, value = tostring(value) })
    local resp = http.post(base, payload, {
      headers = auth_headers(token, "application/json"),
    })
    check_auth(resp, "put " .. tostring(key))
    if not resp.ok then
      error("remy-secrets: POST " .. tostring(key) .. " failed with HTTP " .. tostring(resp.status) .. ": " .. tostring(resp.body))
    end
    return key
  end,

  test = function(ctx)
    local base, token = resolve_config(ctx)
    local resp = http.get(base .. "/download?format=json", {
      headers = auth_headers(token),
    })
    check_auth(resp, "test")
    if not resp.ok then
      error("remy-secrets: test failed with HTTP " .. tostring(resp.status) .. ": " .. tostring(resp.body))
    end
  end,
}
