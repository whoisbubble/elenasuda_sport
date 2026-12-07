# Как развернуть «Порцию» на VPS

Маршрут запроса в браузере `домен → Caddy → Next.js → Go → PostgreSQL`. Caddy принимает интернет-трафик на 80/443 и завершает HTTPS. Next.js передаёт запросы `/api` Go по внутренней сети Docker. Go хранит дневник в PostgreSQL и обращается к DeepSeek через исходящий HTTPS. На хосте порт 3000 привязан к loopback, а PostgreSQL и Go доступны внутри сети Compose.

## 1. VPS, SSH и DNS

Для первого запуска подойдёт VPS с Linux и отдельным пользователем с доступом по SSH. Установите Docker Engine и плагин Compose по инструкции для дистрибутива. Проверьте `docker version` и `docker compose version`. У пользователя, который запускает команды ниже, должен быть доступ к Docker. [Установка Docker Engine](https://docs.docker.com/engine/install/)

В панели домена создайте A-запись, например `food.example.com`, на публичный IPv4 VPS. Если есть рабочий IPv6, добавьте AAAA. Старая AAAA-запись на другой сервер может сорвать проверку домена. При первом запуске проще проверить прямую DNS-запись без проксирования трафика CDN.

В firewall провайдера и на сервере оставьте доступ к SSH и разрешите входящий TCP на 80 и 443. UDP 443 нужен для HTTP/3. Проверьте, что на 80/443 уже не слушает другой веб-сервер.

```bash
getent ahosts food.example.com
sudo ss -ltnp
```

## 2. Загрузить проект и задать переменные

Из домашнего каталога пользователя на VPS:

```bash
git clone https://github.com/whoisbubble/elenasuda_sport.git
cd elenasuda_sport
umask 077
cp .env.example .env
openssl rand -hex 24
nano .env
```

Для закрытого GitHub-репозитория настройте SSH deploy key с доступом на чтение и клонируйте через `git@github.com:whoisbubble/elenasuda_sport.git`. [GitHub deploy keys](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys)

| Переменная | Значение |
| --- | --- |
| `POSTGRES_PASSWORD` | Строка из команды `openssl rand -hex 24` |
| `APP_DOMAIN` | Ваш домен, например `food.example.com` |
| `PUBLIC_ORIGIN` | `https://food.example.com`, с вашим доменом |
| `REGISTRATION_CODE` | Согласованный код приглашения в UTF-8 |
| `DEEPSEEK_API_KEY` | Ваш ключ DeepSeek API |
| `PEREK_API_KEY` | Серверный ключ perek.us для поиска по штрихкоду и названию |
| `AI_REQUESTS_PER_USER_DAY` | Суточный лимит аккаунта, по умолчанию 12 |
| `AI_REQUESTS_GLOBAL_DAY` | Суточный лимит приложения, по умолчанию 40 |

Файл `.env` исключён из Git. После создания нужных аккаунтов можно очистить код и выполнить `docker compose up -d api`, чтобы закрыть регистрацию. При смене `POSTGRES_PASSWORD` на уже работающей базе нужно отдельно сменить пароль роли Postgres, поскольку образ применяет этот параметр только при первой инициализации тома.

## 3. Собрать образы и выпустить сертификат

```bash
docker compose -f compose.yaml -f compose.vps.yaml config --quiet
docker compose -f compose.yaml -f compose.vps.yaml up -d --build --wait
docker compose -f compose.yaml -f compose.vps.yaml ps
docker compose -f compose.yaml -f compose.vps.yaml logs --tail=80 caddy api
curl -I http://food.example.com
curl --fail https://food.example.com/api/health
```

При рабочем DNS и доступных портах Caddy получит сертификат через ACME, включит перенаправление HTTP на HTTPS и будет продлевать сертификат автоматически. Именованный том Caddy сохраняет сертификаты и ключи между пересозданиями контейнера. Если сертификат уже выпущен вручную, Caddy также умеет использовать локальные PEM-файлы. В таком случае смонтируйте сертификат и ключ только для чтения и добавьте директиву `tls <cert> <key>` в Caddyfile. Продление и перезагрузка при использовании собственных файлов остаются на вашей стороне. [Автоматический HTTPS в Caddy](https://caddyserver.com/docs/automatic-https) · [Директива tls](https://caddyserver.com/docs/caddyfile/directives/tls)

Проверьте через браузер вход по HTTPS, запись вручную и одну оценку с DeepSeek. При ошибке входа сверяйте адрес браузера с `PUBLIC_ORIGIN`. При ошибке сертификата проверяйте DNS, проброс 80/443 и сообщения Caddy. При ошибке API сначала откройте `/api/health`, затем проверьте состояние базы и логи Go.

## 4. Обновления, копии и место на диске

Сделайте копию перед обновлением. Эта копия содержит данные аккаунтов и дневников, поэтому храните её в закрытом месте и переносите копии отдельно от VPS.

```bash
mkdir -p -m 700 backups
umask 077
backup="backups/portsiya-$(date -u +%F-%H%M%S).dump"
if docker compose exec -T db pg_dump -U portsiya -d portsiya -Fc > "$backup"; then
  test -s "$backup"
else
  mv "$backup" "$backup.incomplete"
  exit 1
fi
git pull --ff-only
docker compose -f compose.yaml -f compose.vps.yaml up -d --build --wait
```

Чтобы проверить копию, восстановите её в отдельную базу внутри того же контейнера. Выберите ещё не существующее имя, например `portsiya_restore`.

```bash
docker compose exec -T db createdb -U portsiya portsiya_restore
docker compose exec -T db pg_restore --exit-on-error -U portsiya -d portsiya_restore < "$backup"
docker compose exec -T db psql -U portsiya -d portsiya_restore -c 'SELECT count(*) FROM meals;'
```

Для обычного перезапуска используйте `docker compose restart`, а для удаления запущенных контейнеров с сохранением томов — `docker compose down` с тем же набором файлов. Команда `down -v` удаляет том PostgreSQL вместе с данными, а с конфигурацией для VPS ещё и тома Caddy.

На небольшом диске следите за `df -h` и `docker system df`. Старые сборочные слои можно убрать через `docker builder prune`. Логи контейнеров настроены на ротацию, фото в базе не хранятся. Храните несколько свежих копий, а устаревшие удаляйте после проверки, что свежие копии восстанавливаются. Сборка Next.js на VPS требует свободной памяти и места для промежуточного образа. Если VPS не тянет сборку, образ можно собрать в GitHub Actions и вручную скачать из GHCR.

### Обновление уже работающего VPS

На уже работающем VPS сначала сделайте резервную копию командами из шага 4. Затем из текущего каталога репозитория запустите:

```bash
git pull --ff-only
docker compose -f compose.yaml -f compose.vps.yaml up -d --build --wait
docker compose -f compose.yaml -f compose.vps.yaml ps
```

Сохраните существующие `.env` и том базы. Go применит новые миграции при старте поверх существующих записей. Еженедельная очистка комментариев запускается внутри API в понедельник в 00:00 по Владивостоку и после перезапуска. Участники управляют общим доступом к дневнику через **Профиль**.

Миграция `005_recipes.sql` при старте создаёт таблицы рецептов и плана питания в существующем томе PostgreSQL. Для поиска по коду контейнеру API нужен исходящий HTTPS к `world.openfoodfacts.org`. Доступ к справочнику работает с текущим `.env` и без ключа DeepSeek. После пересборки проверьте `/api/health`, создайте тестовый рецепт, добавьте его в план и проверьте поиск по коду `3017620422003`.

Миграция `006_tracker.sql` добавляет личные записи и подписки на push. API сам создаёт ключи VAPID и хранит их в PostgreSQL. Сохраните их вместе с резервной копией базы. Отдельный контейнер или настройка `.env` для уведомлений не требуются. Контейнеру API нужен исходящий HTTPS к службе push браузера. Например, к `*.push.apple.com` для iPhone и `fcm.googleapis.com` для Chrome.

Миграции `007_chat.sql`, `008_activity_memory.sql` и `009_assistant.sql` добавляют чаты, отдельные настройки push, память ассистента и время в планах. Старые записи об активности переносятся в историю тренировок с исходной датой, длительностью и текстом. Миграции `010_health.sql` и `011_analysis.sql` добавляют дневник здоровья, напоминания о замерах, личный контекст и раздельные анализы. Используется текущий `DEEPSEEK_API_KEY`.

После обновления откройте приложение по HTTPS. В **Профиль → Уведомления** включите уведомления устройства и нужные категории. Периодическое напоминание настраивается в **Сегодня → Замеры → Напомнить о замерах**. Для проверки отправьте сообщение и оставьте комментарий с другого аккаунта. На iPhone запускайте приложение с экрана «Домой».

## 5. Как работают GitHub Actions

Workflow в `.github/workflows/ci.yml` запускается после push и на pull request. Runner — временная машина GitHub. Он забирает репозиторий и выполняет три независимые задачи.

1. `backend` запускает PostgreSQL как service container, проверяет Go через `go vet` и тестирует API. Платные вызовы подменяются локальными ответами теста.
2. `frontend` ставит зависимости из lock-файла, проверяет типы и собирает Next.js.
3. `containers` проверяет Compose-конфигурацию, собирает образы, поднимает локальный стек на runner и проверяет `/api/health` через Next.js.

Откройте вкладку **Actions → CI**, выберите запуск и нужную задачу, чтобы увидеть команды и ошибки. GitHub использует только фиктивные данные CI. Реальные ключ DeepSeek, пароль базы и код приглашения остаются в `.env` на VPS. Доставка новой версии происходит вручную командами из шага 4.

Если позже захотите собирать в CI и обновлять VPS вручную через registry, сделайте отдельный job публикации после успешных проверок. Ограничьте его защищённой веткой `main`, выдайте `packages: write` только этому job, присваивайте образам тег коммита и добавьте отдельный Compose override с `image: ghcr.io/...`. На VPS тогда можно выполнить `docker compose pull` и `docker compose up -d --no-build` с этим override. Для закрытых образов дайте серверу доступ к пакету только на чтение. [GitHub Actions](https://docs.github.com/en/actions/get-started/understand-github-actions) · [Публикация Docker-образов](https://docs.github.com/en/actions/use-cases-and-examples/publishing-packages/publishing-docker-images)

## Разработка без Docker

Нужны Node.js 24, Go 1.26+ и работающий PostgreSQL. В окружении Go задайте `DATABASE_URL` и `REGISTRATION_CODE`, по желанию `DEEPSEEK_API_KEY`. Без дополнительных настроек Go слушает `127.0.0.1:8080`, а браузер открывает `http://localhost:3000`. Запустите Go в первом терминале и Next.js во втором.

```bash
cd backend
go run ./cmd/api
```

```bash
cd frontend
npm ci
npm run dev
```

У Go нет автоматической загрузки `.env` при прямом запуске. Docker Compose подставляет переменные из него, а при запуске без Docker задайте их в терминале. Для интеграционных тестов используйте `TEST_DATABASE_URL` на отдельной тестовой базе и команду `go test ./...` из `backend`. Тесты создают и удаляют собственную временную схему.
