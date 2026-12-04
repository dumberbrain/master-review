---
language: angular
prefix: NG
version: 1.0.0
---

# Angular documentation: Angular rules

Rules for `.ts` and `.html` files of an Angular project, applied together with the TypeScript rules. They apply only when the project uses Angular (detected from `package.json`, `angular.json` or the code) and rules marked `since` only from that version. Judge every rule against the project's own architecture: NgModules, `*ngIf` / `*ngFor`, constructor injection and class-based guards are valid patterns and never findings on their own. Written in this project's own words; follow the source links for the full background.

### NG-001 — Subscription never torn down

- **severity**: major
- **status**: active
- **applies-to**: components, directives, pipes, services provided per component
- **look-for**: a `.subscribe(` on a long-lived source (`valueChanges`, a `Subject`, a store selector, `interval`, router events, a websocket) with no `takeUntilDestroyed()`, `async` pipe, `toSignal()`, `take(1)` / `first()` or unsubscribe on destroy
- **not-a-finding**: a single `HttpClient` call (it completes); `take(1)` / `first()`; subscriptions in root singletons that live as long as the app; streams already ended by `takeUntilDestroyed()`
- **why**: the subscription keeps the destroyed component in memory and keeps running its callback, so work, requests and errors pile up every time the view is opened
- **fix**: use the `async` pipe or `toSignal()`; otherwise end the stream with `takeUntilDestroyed()` (inside an injection context or with an injected `DestroyRef`)
- **sources**: https://angular.dev/ecosystem/rxjs-interop, https://angular.dev/api/core/DestroyRef, https://github.com/creativecodersteam/ai-store

```ts
// bad
ngOnInit() { this.form.valueChanges.subscribe((v) => this.save(v)); }
// good
constructor() { this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe((v) => this.save(v)); }
```

### NG-002 — `takeUntil` that never ends the stream

- **severity**: major
- **status**: active
- **applies-to**: `takeUntil(this.destroy$)` teardown
- **look-for**: a `destroy$` subject whose `next()` is never called in `ngOnDestroy` (or the class has no `ngOnDestroy`); `takeUntil` placed before a flattening operator (`switchMap`, `mergeMap`, `concatMap`) so the inner stream outlives it
- **not-a-finding**: `takeUntil` as the last operator with a subject that is completed on destroy
- **why**: the teardown looks present in review but does nothing, so every stream it guards leaks
- **fix**: call `this.destroy$.next(); this.destroy$.complete();` in `ngOnDestroy` and keep `takeUntil` last in the pipe, or switch to `takeUntilDestroyed()`
- **sources**: https://angular.dev/guide/components/lifecycle, https://rxjs.dev/api/operators/takeUntil, https://github.com/creativecodersteam/ai-store

### NG-003 — Listener, timer or observer not released

- **severity**: major
- **status**: active
- **applies-to**: components, directives, services provided per component
- **look-for**: `addEventListener`, `setInterval`, a long `setTimeout`, `ResizeObserver`, `IntersectionObserver`, `MutationObserver` or `Renderer2.listen` added without the matching removal in `ngOnDestroy` or `DestroyRef.onDestroy`
- **not-a-finding**: `@HostListener` and template event bindings (Angular removes them); `Renderer2.listen` whose returned function is called on destroy
- **why**: the callback keeps firing after the view is gone and keeps the component and its DOM alive
- **fix**: register the cleanup next to the setup: `inject(DestroyRef).onDestroy(() => clearInterval(id))`, `observer.disconnect()`, or the function `Renderer2.listen` returns
- **sources**: https://angular.dev/api/core/DestroyRef, https://angular.dev/guide/components/lifecycle, https://github.com/creativecodersteam/ai-store

### NG-004 — `shareReplay` keeps an endless source running

- **severity**: minor
- **status**: active
- **applies-to**: shared observables in services and stores
- **look-for**: `shareReplay(1)` or `shareReplay({ bufferSize: 1 })` without `refCount: true` on a source that never completes (`Subject`, `interval`, websocket, `valueChanges`, store selector)
- **not-a-finding**: `shareReplay(1)` on a single `HttpClient` call or another source that completes
- **why**: the source stays subscribed after the last subscriber leaves, so polling, sockets and listeners keep running for the life of the app
- **fix**: `shareReplay({ bufferSize: 1, refCount: true })`, or convert once with `toSignal()`
- **sources**: https://angular.dev/ecosystem/rxjs-interop, https://rxjs.dev/api/operators/shareReplay, https://github.com/creativecodersteam/ai-store

### NG-005 — Stale response can overwrite a newer one

- **severity**: major
- **status**: active
- **applies-to**: searches, typeaheads, filters, route and query parameter loading
- **look-for**: a read driven by user input or route params that uses `mergeMap` / `concatMap`, or subscribes to a new HTTP call on every change, so a slow earlier response can land after a later one; typeahead without `debounceTime` / `distinctUntilChanged`
- **not-a-finding**: writes (save, delete), where cancelling would be wrong; see NG-006
- **why**: the screen shows results for an old query or another record than the one selected
- **fix**: `debounceTime` + `distinctUntilChanged` + `switchMap` for reads; or a `resource()` / `httpResource()` where the version has it
- **sources**: https://angular.dev/guide/http, https://rxjs.dev/api/operators/switchMap, https://github.com/yogndrr/engineering-standards

```ts
// bad
this.query.valueChanges.pipe(mergeMap((q) => this.api.search(q)))
// good
this.query.valueChanges.pipe(debounceTime(300), distinctUntilChanged(), switchMap((q) => this.api.search(q)))
```

### NG-006 — Write can be cancelled or submitted twice

- **severity**: major
- **status**: active
- **applies-to**: submit and click handlers, action streams
- **look-for**: a POST / PUT / PATCH / DELETE inside `switchMap` (a second action cancels the first in the UI while the server may still apply it); a submit or click handler that starts a write with no `exhaustMap`, busy flag or disabled button
- **not-a-finding**: action streams already guarded with `exhaustMap` or `concatMap`; buttons disabled while the request runs
- **why**: double clicks create duplicate orders or payments, and cancelled writes leave the UI out of step with the server
- **fix**: `exhaustMap` to ignore repeats or `concatMap` to queue them, and disable the control while the request is in flight
- **sources**: https://angular.dev/guide/http, https://rxjs.dev/api/operators/exhaustMap, https://github.com/yogndrr/engineering-standards

### NG-007 — Nested subscribe

- **severity**: minor
- **status**: active
- **applies-to**: observable code
- **look-for**: a `.subscribe(` inside another subscription's callback
- **why**: the inner subscription is never torn down with the outer one, its order is unpredictable, and errors in it are easy to lose
- **fix**: flatten with `switchMap`, `concatMap`, `mergeMap` or `forkJoin` and subscribe once (or bind with the `async` pipe / `toSignal()`)
- **sources**: https://angular.dev/ecosystem/rxjs-interop, https://rxjs.dev/guide/higher-order-observables, https://github.com/creativecodersteam/ai-store

### NG-008 — One field written by several async sources

- **severity**: major
- **status**: active
- **applies-to**: component and service state, signals
- **look-for**: the same field or signal set from two or more independent subscriptions, promises or callbacks with no defined order (e.g. one from the route, one from a refresh timer)
- **why**: whichever response arrives last wins, so the state flips between values depending on network timing
- **fix**: derive the value from one combined stream (`combineLatest`, `switchMap`) or with `computed()`, so it has a single source of truth
- **sources**: https://angular.dev/guide/signals, https://github.com/creativecodersteam/ai-store

### NG-009 — Signal written inside `computed()`

- **severity**: major
- **status**: active
- **applies-to**: `computed()`
- **since**: angular 16
- **look-for**: `.set(`, `.update(` or another state change (including calling a method that writes a signal) inside a `computed()` callback
- **why**: Angular throws (NG0600) when the computed value is read, and even where it does not, the derivation is no longer pure
- **fix**: keep `computed()` pure; move the write to the event handler, or use `linkedSignal()` / an effect where the version has it
- **sources**: https://angular.dev/guide/signals, https://github.com/creativecodersteam/ai-store

### NG-010 — Effect without cleanup, or used to copy state

- **severity**: minor
- **status**: active
- **applies-to**: `effect()`
- **since**: angular 16
- **look-for**: an `effect()` that starts a timer, listener or subscription without releasing it through `onCleanup`; an effect whose only job is to set another signal from signals (derived state)
- **not-a-finding**: effects that sync to something outside Angular (local storage, a chart library, logging)
- **why**: every re-run stacks another timer or listener; copying state in an effect adds a stale render and two values that can drift
- **fix**: register cleanup with `effect((onCleanup) => { …; onCleanup(() => …); })`; compute derived values with `computed()`
- **sources**: https://angular.dev/guide/signals, https://github.com/creativecodersteam/ai-store

### NG-011 — Unbounded cache in a root service

- **severity**: major
- **status**: active
- **applies-to**: `providedIn: 'root'` services, stores
- **look-for**: a `Map`, object or array in an app-wide service that gains an entry per id, query or request and is never evicted, capped or cleared (e.g. on logout)
- **why**: memory grows for the whole session, and data of the previous user can stay visible after logout
- **fix**: cap the size or evict old entries, invalidate on logout, or scope the cache to the feature that needs it
- **sources**: https://angular.dev/guide/di/hierarchical-dependency-injection, https://github.com/creativecodersteam/ai-store

### NG-012 — In-place mutation hides a change

- **severity**: major
- **status**: active
- **applies-to**: inputs of `OnPush` components, signals holding objects or arrays
- **look-for**: `push`, `splice`, `sort` or property assignment on an array or object that is passed to an `OnPush` child input; `signal.update((list) => { list.push(x); return list; })` that returns the same reference
- **not-a-finding**: mutation of local data that no `OnPush` child or signal consumer reads
- **why**: Angular compares references, so the child or the signal's consumers never see the change and the view stays stale
- **fix**: replace the reference: `this.items = [...this.items, item]`, `list.update((l) => [...l, item])`
- **sources**: https://angular.dev/best-practices/skipping-subtrees, https://angular.dev/guide/signals, https://github.com/yogndrr/engineering-standards

### NG-013 — Costly work in a template binding

- **severity**: minor
- **status**: active
- **applies-to**: templates, getters used by templates
- **look-for**: a method call or getter in a binding that filters, sorts, maps, formats or allocates on every change detection run (`{{ total() }}` that loops a list, `@for (x of filtered())` where `filtered()` builds a new array); `Math.random()` or `new Date()` in a binding
- **not-a-finding**: reading a signal (`count()`), cheap property getters, pure pipes
- **why**: the work runs on every change detection pass, which slows typing and scrolling as the data grows
- **fix**: compute once with `computed()`, a pure pipe or a field updated when the inputs change
- **sources**: https://angular.dev/best-practices/runtime-performance, https://github.com/yogndrr/engineering-standards

### NG-014 — List rendered without stable identity

- **severity**: minor
- **status**: active
- **applies-to**: `@for` blocks, `*ngFor`
- **look-for**: `@for` with `track $index` or `track item` (the object) on a list that is reloaded from the server, reordered or filtered; `*ngFor` over such a list with no `trackBy`
- **not-a-finding**: static lists; `track item.id` or another stable key
- **why**: Angular recreates every row's DOM on each refresh, losing focus, input state and animations, and costing time on long lists
- **fix**: `@for (item of items(); track item.id)`, or `trackBy` returning the id with `*ngFor`
- **sources**: https://angular.dev/guide/templates/control-flow, https://github.com/creativecodersteam/ai-store

### NG-015 — Write request retried automatically

- **severity**: major
- **status**: active
- **applies-to**: `retry` / `retryWhen` operators, retrying interceptors
- **look-for**: `retry(...)` on a POST / PUT / PATCH / DELETE, or an interceptor that retries every method, with no idempotency key the server honours
- **not-a-finding**: retries limited to GET / HEAD, or writes that send an idempotency key
- **why**: a request that timed out on the client may have succeeded on the server, so a retry repeats the order, payment or email
- **fix**: retry only safe methods; for writes, send an idempotency key or let the user retry explicitly
- **sources**: https://angular.dev/guide/http/interceptors, https://rxjs.dev/api/operators/retry, https://github.com/yogndrr/engineering-standards

### NG-016 — Error swallowed in a stream

- **severity**: minor
- **status**: active
- **applies-to**: `catchError`, `subscribe` error handlers
- **look-for**: `catchError(() => of(null))`, `catchError(() => EMPTY)` or an empty error callback with no user-facing state and no logging; branching on the error message text instead of a status or code
- **not-a-finding**: errors already handled by a global interceptor or `ErrorHandler` that the project uses for this case
- **why**: the user sees nothing (or a spinner forever) and the failure leaves no trace for support
- **fix**: map the error to an explicit error state the template shows, and log it once; branch on `status` or an error `code`
- **sources**: https://angular.dev/guide/http/making-requests, https://github.com/yogndrr/engineering-standards

### NG-017 — Async view without loading, error or empty state

- **severity**: minor
- **status**: active
- **applies-to**: views bound to HTTP data, loading flags
- **look-for**: a new async view that has no error or empty state, or shows the loading state when the result is empty; a `loading = true` that is reset only in the success callback (not in `finalize` or the error path)
- **why**: one failed or empty response leaves the screen blank or spinning with no way out
- **fix**: model loading / error / empty / data explicitly (or use `resource()` state where available) and reset flags in `finalize`
- **sources**: https://angular.dev/guide/http/making-requests, https://github.com/yogndrr/engineering-standards

### NG-018 — Raw `fetch` or `XMLHttpRequest` in app code

- **severity**: minor
- **status**: active
- **applies-to**: services and components that call the backend
- **look-for**: `fetch(` or `new XMLHttpRequest()` for the app's own API in Angular code
- **not-a-finding**: `HttpClient` configured `withFetch()`; service workers; third-party SDKs outside Angular DI
- **why**: the call bypasses the app's interceptors (auth header, error handling, logging), `HttpClient` testing utilities and SSR transfer state
- **fix**: inject `HttpClient` and call the API through it
- **sources**: https://angular.dev/guide/http, https://github.com/creativecodersteam/ai-store

### NG-019 — Sanitization bypassed for untrusted content

- **severity**: blocker
- **status**: active
- **applies-to**: `DomSanitizer`, direct DOM access
- **look-for**: `bypassSecurityTrustHtml`, `bypassSecurityTrustUrl`, `bypassSecurityTrustResourceUrl`, `bypassSecurityTrustScript` or `bypassSecurityTrustStyle` on data from users, the API or the URL; `nativeElement.innerHTML` / `outerHTML`, `insertAdjacentHTML`, `document.write` or `Renderer2.setProperty(el, 'innerHTML', …)` with such data
- **not-a-finding**: `[innerHTML]` bindings (Angular sanitizes them); bypass calls on constant strings in the code
- **why**: it turns off Angular's XSS protection, so an attacker's markup runs as script in the user's session
- **fix**: bind with `[innerHTML]` and let Angular sanitize, or sanitize with a vetted library before any bypass; never write HTML through `ElementRef`
- **sources**: https://angular.dev/best-practices/security, https://github.com/yogndrr/engineering-standards

```ts
// bad
this.html = this.sanitizer.bypassSecurityTrustHtml(comment.body);
// good
// template: <div [innerHTML]="comment.body"></div>
```

### NG-020 — Role check only in the client

- **severity**: major
- **status**: active
- **applies-to**: route guards, role conditions in templates and components
- **look-for**: a new guard, `@if` / `*ngIf` or disabled state that hides an admin or owner-only action or data, where the diff shows no matching check on the server (the API call carries nothing the server could authorize, or the server code in the diff has none)
- **not-a-finding**: hiding controls for convenience when the server check is visible in the diff or project; when the server code is not available, report it with `verify` instead of as a defect
- **why**: anyone can call the API directly or flip the flag in the browser, so the client check protects nothing
- **fix**: enforce the permission on the server for every endpoint; keep the client check only as UX
- **sources**: https://angular.dev/best-practices/security, https://github.com/yogndrr/engineering-standards

### NG-021 — Secret in an environment file or build config

- **severity**: blocker
- **status**: active
- **applies-to**: `environment*.ts`, `angular.json`, `app.config.ts`, files bundled into the browser
- **look-for**: API secrets, client secrets, private keys, database or service credentials in code that ships to the browser
- **not-a-finding**: values that are public by design (publishable keys, web SDK config, API base URLs, public keys)
- **why**: everything in the bundle can be read by any visitor, so the secret is leaked the moment the app is deployed
- **fix**: keep secrets on the server; rotate the leaked secret; give the browser only short-lived, scoped tokens
- **sources**: https://angular.dev/tools/cli/environments, https://angular.dev/best-practices/security, https://github.com/yogndrr/engineering-standards

### NG-022 — Form reset or navigation before the save succeeds

- **severity**: minor
- **status**: active
- **applies-to**: form submit handlers
- **look-for**: `form.reset()`, closing a dialog or `router.navigate` right after starting the save instead of after it succeeds; a failed save that clears what the user typed
- **why**: when the request fails, the user's input is gone and they may not even see the error
- **fix**: reset, close or navigate in the success path only, and keep the form value on error
- **sources**: https://angular.dev/guide/forms/reactive-forms, https://github.com/yogndrr/engineering-standards

### NG-023 — Mixed input, output and query styles in one component

- **severity**: suggestion
- **status**: active
- **applies-to**: components and directives
- **since**: angular 17
- **look-for**: new `@Input()` / `@Output()` / `@ViewChild()` added next to `input()` / `output()` / `viewChild()` in the same class, or the other way round, without a migration in scope
- **not-a-finding**: a class or project that consistently uses one style; decorator APIs on their own (they are not deprecated)
- **why**: two change-propagation models in one class make it unclear which members are signals and when they update
- **fix**: follow the style the class already uses, or migrate the whole class in one change
- **sources**: https://angular.dev/guide/components/inputs, https://github.com/yogndrr/engineering-standards

### NG-024 — Mixed control-flow syntax in one template

- **severity**: suggestion
- **status**: active
- **applies-to**: templates
- **since**: angular 17
- **look-for**: new `*ngIf` / `*ngFor` / `*ngSwitch` added to a template that already uses `@if` / `@for` / `@switch`, or the other way round
- **not-a-finding**: a template or project that consistently uses structural directives (they are deprecated but not removed, and valid on any version)
- **why**: readers must know both syntaxes for one file, and later migration tools have to handle the mix
- **fix**: use the syntax the template already uses, or migrate the whole template (`ng generate @angular/core:control-flow`)
- **sources**: https://angular.dev/guide/templates/control-flow, https://github.com/yogndrr/engineering-standards
