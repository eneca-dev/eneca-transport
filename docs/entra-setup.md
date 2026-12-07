# Регистрация приложения в Entra ID

Коротко: что нажимать на `entra.microsoft.com`, чтобы вкладка в Teams пускала
сотрудников через SSO. Это регистрация **вкладки**; у бота Teams своя,
отдельная — она заводится в `dev.teams.microsoft.com` → Tools → Bot management.

Домен к этому моменту должен быть известен: он попадает в Application ID URI,
и менять его потом — переделывать ещё и бота, и манифест Teams.

## Шаги

**1. App registrations → New registration**

- Имя: `ЭНЭКА.Командировки`
- Тип: **Accounts in this organizational directory only**
- Redirect URI: не заполнять
- **Register** → записать **Application (client) ID** и **Directory (tenant) ID**

**2. Manage → Manifest: `requestedAccessTokenVersion` = `2`**

Строго до шага 3. В тенанте действует политика «All newly added URIs must
contain a tenant verified domain, tenant ID, or app ID». Приложения с
v2-токенами от неё освобождены, остальным адрес на `vercel.app` отклонят.

**3. Expose an API → Application ID URI → Edit**

`api://trips.eneca.by/botid-<client-id>`

Префикс `botid-` нужен потому, что в приложении есть и бот, и вкладка.

**4. Add a scope**

- Имя: `access_as_user`
- Кто может соглашаться: **Admins and users**
- Отображаемые имена и описания — по-русски, их видит сотрудник

**5. Authorized client applications → Add a client application**

Оба идентификатора, иначе SSO не работает молча, без ошибки:

- `1fec8e78-bce4-4aaf-ab1b-5451cc387264` — Teams desktop и mobile
- `5e3ce6c0-2b1f-4285-8d4b-75ee78787346` — Teams web

**6. API permissions → Add a permission → Microsoft Graph**

- Delegated: `openid`, `profile`, `email`, `offline_access`, `User.Read`
- Application: `User.Read.All` — синхронизация справочника сотрудников
- **Grant admin consent** — однократно, нужен администратор тенанта

**7. Certificates & secrets → New client secret**

Значение записать сразу, второй раз оно не показывается. В `.env.local` и в
переменные Vercel это `ENTRA_CLIENT_SECRET`.

## Что куда попадает

| Переменная | Откуда |
|---|---|
| `ENTRA_TENANT_ID` | шаг 1, Directory (tenant) ID |
| `NEXT_PUBLIC_ENTRA_CLIENT_ID` | шаг 1, Application (client) ID |
| `ENTRA_CLIENT_SECRET` | шаг 7 |
| `MICROSOFT_APP_TENANT_ID` | тот же GUID, что `ENTRA_TENANT_ID` |

## Если не работает

- **Вкладка не пускает, ошибок нет** — не добавлены клиенты Teams из шага 5.
- **Application ID URI отклонён** — не выставлен `requestedAccessTokenVersion = 2`
  (шаг 2) либо домен не верифицирован в тенанте.
- **Справочник сотрудников пуст** — не нажат Grant admin consent на `User.Read.All`.
- **Вкладка не открывается в браузере** — так и задумано: токен берётся через
  `teams-js getAuthToken()`, которому нужен клиент Teams.
