import { describe, test, expect, afterEach } from 'vitest'
import { env } from 'cloudflare:workers'
import { ensureOAuthClient, resolveOidcConfig, getAuth } from './db'

const mutableEnv = env as unknown as Record<string, string | undefined>

function restoreEnv(saved: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) {
      delete mutableEnv[k]
    } else {
      mutableEnv[k] = v
    }
  }
}

describe('custom OIDC & ADMIN_EMAILS protection', () => {
  const saved = {
    OIDC_ISSUER: mutableEnv.OIDC_ISSUER,
    OIDC_CLIENT_ID: mutableEnv.OIDC_CLIENT_ID,
    OIDC_CLIENT_SECRET: mutableEnv.OIDC_CLIENT_SECRET,
    ADMIN_EMAILS: mutableEnv.ADMIN_EMAILS,
  }

  afterEach(() => {
    restoreEnv(saved)
  })

  test('resolveOidcConfig uses custom OIDC_ISSUER and static client credentials when set', () => {
    mutableEnv.OIDC_ISSUER = 'https://remy-id.ubuntusoftware.net/api/auth/'
    mutableEnv.OIDC_CLIENT_ID = 'remy-secrets-web'
    mutableEnv.OIDC_CLIENT_SECRET = 'top-secret'
    mutableEnv.ADMIN_EMAILS = 'Alice@Example.com, bob@example.com '

    const cfg = resolveOidcConfig()
    expect(cfg.isCustomOidc).toBe(true)
    expect(cfg.issuer).toBe('https://remy-id.ubuntusoftware.net/api/auth')
    expect(cfg.discoveryUrl).toBe('https://remy-id.ubuntusoftware.net/api/auth/.well-known/openid-configuration')
    expect(cfg.staticClientId).toBe('remy-secrets-web')
    expect(cfg.clientSecret).toBe('top-secret')
    expect(cfg.allowedEmails).toEqual(new Set(['alice@example.com', 'bob@example.com']))
  })

  test('ensureOAuthClient returns static OIDC_CLIENT_ID without calling dynamic registration', async () => {
    mutableEnv.OIDC_ISSUER = 'https://remy-id.ubuntusoftware.net/api/auth'
    mutableEnv.OIDC_CLIENT_ID = 'remy-secrets-static'

    const req = new Request('https://secrets.example.com/login')
    const clientId = await ensureOAuthClient(req)
    expect(clientId).toBe('remy-secrets-static')
  })

  test('ADMIN_EMAILS allows approved users and blocks unapproved signups', async () => {
    mutableEnv.OIDC_CLIENT_ID = 'remy-secrets-static'
    mutableEnv.ADMIN_EMAILS = 'allowed@example.com'

    const req = new Request('http://e.ly/api/auth/sign-up/email')
    const auth = await getAuth(req)

    const allowed = await auth.api.signUpEmail({
      body: {
        email: 'allowed@example.com',
        password: 'strong-password-1234',
        name: 'Allowed Admin',
      },
    })
    expect(allowed.user.email).toBe('allowed@example.com')

    await expect(
      auth.api.signUpEmail({
        body: {
          email: 'intruder@example.com',
          password: 'strong-password-1234',
          name: 'Intruder',
        },
      }),
    ).rejects.toThrow()
  })
})
