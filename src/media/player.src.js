"use strict";
(() => {
    var Hp = Object.create;
    var ls = Object.defineProperty;
    var qp = Object.getOwnPropertyDescriptor;
    var Lp = Object.getOwnPropertyNames;
    var Gp = Object.getPrototypeOf,
        Yp = Object.prototype.hasOwnProperty;
    var Vp = (t, e, a) => e in t ? ls(t, e, {
        enumerable: !0,
        configurable: !0,
        writable: !0,
        value: a
    }) : t[e] = a;
    var ve = (t, e) => () => {
        try {
            return e || t((e = {
                exports: {}
            }).exports, e), e.exports
        } catch (a) {
            throw e = 0, a
        }
    };
    var jp = (t, e, a, n) => {
        if (e && typeof e == "object" || typeof e == "function")
            for (let i of Lp(e)) !Yp.call(t, i) && i !== a && ls(t, i, {
                get: () => e[i],
                enumerable: !(n = qp(e, i)) || n.enumerable
            });
        return t
    };
    var ft = (t, e, a) => (a = t != null ? Hp(Gp(t)) : {}, jp(e || !t || !t.__esModule ? ls(a, "default", {
        value: t,
        enumerable: !0
    }) : a, t));
    var f = (t, e, a) => Vp(t, typeof e != "symbol" ? e + "" : e, a);
    var hc = ve(at => {
        "use strict";

        function os(t, e) {
            var a = t.length;
            t.push(e);
            t: for (; 0 < a;) {
                var n = a - 1 >>> 1,
                    i = t[n];
                if (0 < el(i, e)) t[n] = e, t[a] = i, a = n;
                else break t
            }
        }

        function ge(t) {
            return t.length === 0 ? null : t[0]
        }

        function nl(t) {
            if (t.length === 0) return null;
            var e = t[0],
                a = t.pop();
            if (a !== e) {
                t[0] = a;
                t: for (var n = 0, i = t.length, l = i >>> 1; n < l;) {
                    var u = 2 * (n + 1) - 1,
                        s = t[u],
                        r = u + 1,
                        o = t[r];
                    if (0 > el(s, a)) r < i && 0 > el(o, s) ? (t[n] = o, t[r] = a, n = r) : (t[n] = s, t[u] = a, n = u);
                    else if (r < i && 0 > el(o, a)) t[n] = o, t[r] = a, n = r;
                    else break t
                }
            }
            return e
        }

        function el(t, e) {
            var a = t.sortIndex - e.sortIndex;
            return a !== 0 ? a : t.id - e.id
        }
        at.unstable_now = void 0;
        typeof performance == "object" && typeof performance.now == "function" ? (ic = performance, at.unstable_now = function() {
            return ic.now()
        }) : (us = Date, lc = us.now(), at.unstable_now = function() {
            return us.now() - lc
        });
        var ic, us, lc, we = [],
            Je = [],
            Qp = 1,
            ee = null,
            Ct = 3,
            cs = !1,
            Jn = !1,
            Fn = !1,
            fs = !1,
            rc = typeof setTimeout == "function" ? setTimeout : null,
            oc = typeof clearTimeout == "function" ? clearTimeout : null,
            uc = typeof setImmediate < "u" ? setImmediate : null;

        function al(t) {
            for (var e = ge(Je); e !== null;) {
                if (e.callback === null) nl(Je);
                else if (e.startTime <= t) nl(Je), e.sortIndex = e.expirationTime, os(we, e);
                else break;
                e = ge(Je)
            }
        }

        function ds(t) {
            if (Fn = !1, al(t), !Jn)
                if (ge(we) !== null) Jn = !0, $a || ($a = !0, Pa());
                else {
                    var e = ge(Je);
                    e !== null && hs(ds, e.startTime - t)
                }
        }
        var $a = !1,
            Pn = -1,
            cc = 5,
            fc = -1;

        function dc() {
            return fs ? !0 : !(at.unstable_now() - fc < cc)
        }

        function ss() {
            if (fs = !1, $a) {
                var t = at.unstable_now();
                fc = t;
                var e = !0;
                try {
                    t: {
                        Jn = !1,
                        Fn && (Fn = !1, oc(Pn), Pn = -1),
                        cs = !0;
                        var a = Ct;
                        try {
                            e: {
                                for (al(t), ee = ge(we); ee !== null && !(ee.expirationTime > t && dc());) {
                                    var n = ee.callback;
                                    if (typeof n == "function") {
                                        ee.callback = null, Ct = ee.priorityLevel;
                                        var i = n(ee.expirationTime <= t);
                                        if (t = at.unstable_now(), typeof i == "function") {
                                            ee.callback = i, al(t), e = !0;
                                            break e
                                        }
                                        ee === ge(we) && nl(we), al(t)
                                    } else nl(we);
                                    ee = ge(we)
                                }
                                if (ee !== null) e = !0;
                                else {
                                    var l = ge(Je);
                                    l !== null && hs(ds, l.startTime - t), e = !1
                                }
                            }
                            break t
                        }
                        finally {
                            ee = null, Ct = a, cs = !1
                        }
                        e = void 0
                    }
                }
                finally {
                    e ? Pa() : $a = !1
                }
            }
        }
        var Pa;
        typeof uc == "function" ? Pa = function() {
            uc(ss)
        } : typeof MessageChannel < "u" ? (rs = new MessageChannel, sc = rs.port2, rs.port1.onmessage = ss, Pa = function() {
            sc.postMessage(null)
        }) : Pa = function() {
            rc(ss, 0)
        };
        var rs, sc;

        function hs(t, e) {
            Pn = rc(function() {
                t(at.unstable_now())
            }, e)
        }
        at.unstable_IdlePriority = 5;
        at.unstable_ImmediatePriority = 1;
        at.unstable_LowPriority = 4;
        at.unstable_NormalPriority = 3;
        at.unstable_Profiling = null;
        at.unstable_UserBlockingPriority = 2;
        at.unstable_cancelCallback = function(t) {
            t.callback = null
        };
        at.unstable_forceFrameRate = function(t) {
            0 > t || 125 < t ? console.error("forceFrameRate takes a positive int between 0 and 125, forcing frame rates higher than 125 fps is not supported") : cc = 0 < t ? Math.floor(1e3 / t) : 5
        };
        at.unstable_getCurrentPriorityLevel = function() {
            return Ct
        };
        at.unstable_next = function(t) {
            switch (Ct) {
                case 1:
                case 2:
                case 3:
                    var e = 3;
                    break;
                default:
                    e = Ct
            }
            var a = Ct;
            Ct = e;
            try {
                return t()
            } finally {
                Ct = a
            }
        };
        at.unstable_requestPaint = function() {
            fs = !0
        };
        at.unstable_runWithPriority = function(t, e) {
            switch (t) {
                case 1:
                case 2:
                case 3:
                case 4:
                case 5:
                    break;
                default:
                    t = 3
            }
            var a = Ct;
            Ct = t;
            try {
                return e()
            } finally {
                Ct = a
            }
        };
        at.unstable_scheduleCallback = function(t, e, a) {
            var n = at.unstable_now();
            switch (typeof a == "object" && a !== null ? (a = a.delay, a = typeof a == "number" && 0 < a ? n + a : n) : a = n, t) {
                case 1:
                    var i = -1;
                    break;
                case 2:
                    i = 250;
                    break;
                case 5:
                    i = 1073741823;
                    break;
                case 4:
                    i = 1e4;
                    break;
                default:
                    i = 5e3
            }
            return i = a + i, t = {
                id: Qp++,
                callback: e,
                priorityLevel: t,
                startTime: a,
                expirationTime: i,
                sortIndex: -1
            }, a > n ? (t.sortIndex = a, os(Je, t), ge(we) === null && t === ge(Je) && (Fn ? (oc(Pn), Pn = -1) : Fn = !0, hs(ds, a - n))) : (t.sortIndex = i, os(we, t), Jn || cs || (Jn = !0, $a || ($a = !0, Pa()))), t
        };
        at.unstable_shouldYield = dc;
        at.unstable_wrapCallback = function(t) {
            var e = Ct;
            return function() {
                var a = Ct;
                Ct = e;
                try {
                    return t.apply(this, arguments)
                } finally {
                    Ct = a
                }
            }
        }
    });
    var pc = ve((hg, mc) => {
        "use strict";
        mc.exports = hc()
    });
    var xc = ve(U => {
        "use strict";
        var ys = Symbol.for("react.transitional.element"),
            Xp = Symbol.for("react.portal"),
            Zp = Symbol.for("react.fragment"),
            Kp = Symbol.for("react.strict_mode"),
            Jp = Symbol.for("react.profiler"),
            Fp = Symbol.for("react.consumer"),
            Pp = Symbol.for("react.context"),
            $p = Symbol.for("react.forward_ref"),
            Wp = Symbol.for("react.suspense"),
            Ip = Symbol.for("react.memo"),
            Sc = Symbol.for("react.lazy"),
            t0 = Symbol.for("react.activity"),
            yc = Symbol.iterator;

        function e0(t) {
            return t === null || typeof t != "object" ? null : (t = yc && t[yc] || t["@@iterator"], typeof t == "function" ? t : null)
        }
        var Tc = {
                isMounted: function() {
                    return !1
                },
                enqueueForceUpdate: function() {},
                enqueueReplaceState: function() {},
                enqueueSetState: function() {}
            },
            Ec = Object.assign,
            Mc = {};

        function Ia(t, e, a) {
            this.props = t, this.context = e, this.refs = Mc, this.updater = a || Tc
        }
        Ia.prototype.isReactComponent = {};
        Ia.prototype.setState = function(t, e) {
            if (typeof t != "object" && typeof t != "function" && t != null) throw Error("takes an object of state variables to update or a function which returns an object of state variables.");
            this.updater.enqueueSetState(this, t, e, "setState")
        };
        Ia.prototype.forceUpdate = function(t) {
            this.updater.enqueueForceUpdate(this, t, "forceUpdate")
        };

        function kc() {}
        kc.prototype = Ia.prototype;

        function vs(t, e, a) {
            this.props = t, this.context = e, this.refs = Mc, this.updater = a || Tc
        }
        var gs = vs.prototype = new kc;
        gs.constructor = vs;
        Ec(gs, Ia.prototype);
        gs.isPureReactComponent = !0;
        var vc = Array.isArray;

        function ps() {}
        var $ = {
                H: null,
                A: null,
                T: null,
                S: null
            },
            Ac = Object.prototype.hasOwnProperty;

        function bs(t, e, a) {
            var n = a.ref;
            return {
                $$typeof: ys,
                type: t,
                key: e,
                ref: n !== void 0 ? n : null,
                props: a
            }
        }

        function a0(t, e) {
            return bs(t.type, e, t.props)
        }

        function Ss(t) {
            return typeof t == "object" && t !== null && t.$$typeof === ys
        }

        function n0(t) {
            var e = {
                "=": "=0",
                ":": "=2"
            };
            return "$" + t.replace(/[=:]/g, function(a) {
                return e[a]
            })
        }
        var gc = /\/+/g;

        function ms(t, e) {
            return typeof t == "object" && t !== null && t.key != null ? n0("" + t.key) : e.toString(36)
        }

        function i0(t) {
            switch (t.status) {
                case "fulfilled":
                    return t.value;
                case "rejected":
                    throw t.reason;
                default:
                    switch (typeof t.status == "string" ? t.then(ps, ps) : (t.status = "pending", t.then(function(e) {
                            t.status === "pending" && (t.status = "fulfilled", t.value = e)
                        }, function(e) {
                            t.status === "pending" && (t.status = "rejected", t.reason = e)
                        })), t.status) {
                        case "fulfilled":
                            return t.value;
                        case "rejected":
                            throw t.reason
                    }
            }
            throw t
        }

        function Wa(t, e, a, n, i) {
            var l = typeof t;
            (l === "undefined" || l === "boolean") && (t = null);
            var u = !1;
            if (t === null) u = !0;
            else switch (l) {
                case "bigint":
                case "string":
                case "number":
                    u = !0;
                    break;
                case "object":
                    switch (t.$$typeof) {
                        case ys:
                        case Xp:
                            u = !0;
                            break;
                        case Sc:
                            return u = t._init, Wa(u(t._payload), e, a, n, i)
                    }
            }
            if (u) return i = i(t), u = n === "" ? "." + ms(t, 0) : n, vc(i) ? (a = "", u != null && (a = u.replace(gc, "$&/") + "/"), Wa(i, e, a, "", function(o) {
                return o
            })) : i != null && (Ss(i) && (i = a0(i, a + (i.key == null || t && t.key === i.key ? "" : ("" + i.key).replace(gc, "$&/") + "/") + u)), e.push(i)), 1;
            u = 0;
            var s = n === "" ? "." : n + ":";
            if (vc(t))
                for (var r = 0; r < t.length; r++) n = t[r], l = s + ms(n, r), u += Wa(n, e, a, l, i);
            else if (r = e0(t), typeof r == "function")
                for (t = r.call(t), r = 0; !(n = t.next()).done;) n = n.value, l = s + ms(n, r++), u += Wa(n, e, a, l, i);
            else if (l === "object") {
                if (typeof t.then == "function") return Wa(i0(t), e, a, n, i);
                throw e = String(t), Error("Objects are not valid as a React child (found: " + (e === "[object Object]" ? "object with keys {" + Object.keys(t).join(", ") + "}" : e) + "). If you meant to render a collection of children, use an array instead.")
            }
            return u
        }

        function il(t, e, a) {
            if (t == null) return t;
            var n = [],
                i = 0;
            return Wa(t, n, "", "", function(l) {
                return e.call(a, l, i++)
            }), n
        }

        function l0(t) {
            if (t._status === -1) {
                var e = t._result;
                e = e(), e.then(function(a) {
                    (t._status === 0 || t._status === -1) && (t._status = 1, t._result = a)
                }, function(a) {
                    (t._status === 0 || t._status === -1) && (t._status = 2, t._result = a)
                }), t._status === -1 && (t._status = 0, t._result = e)
            }
            if (t._status === 1) return t._result.default;
            throw t._result
        }
        var bc = typeof reportError == "function" ? reportError : function(t) {
                if (typeof window == "object" && typeof window.ErrorEvent == "function") {
                    var e = new window.ErrorEvent("error", {
                        bubbles: !0,
                        cancelable: !0,
                        message: typeof t == "object" && t !== null && typeof t.message == "string" ? String(t.message) : String(t),
                        error: t
                    });
                    if (!window.dispatchEvent(e)) return
                } else if (typeof process == "object" && typeof process.emit == "function") {
                    process.emit("uncaughtException", t);
                    return
                }
                console.error(t)
            },
            u0 = {
                map: il,
                forEach: function(t, e, a) {
                    il(t, function() {
                        e.apply(this, arguments)
                    }, a)
                },
                count: function(t) {
                    var e = 0;
                    return il(t, function() {
                        e++
                    }), e
                },
                toArray: function(t) {
                    return il(t, function(e) {
                        return e
                    }) || []
                },
                only: function(t) {
                    if (!Ss(t)) throw Error("React.Children.only expected to receive a single React element child.");
                    return t
                }
            };
        U.Activity = t0;
        U.Children = u0;
        U.Component = Ia;
        U.Fragment = Zp;
        U.Profiler = Jp;
        U.PureComponent = vs;
        U.StrictMode = Kp;
        U.Suspense = Wp;
        U.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = $;
        U.__COMPILER_RUNTIME = {
            __proto__: null,
            c: function(t) {
                return $.H.useMemoCache(t)
            }
        };
        U.cache = function(t) {
            return function() {
                return t.apply(null, arguments)
            }
        };
        U.cacheSignal = function() {
            return null
        };
        U.cloneElement = function(t, e, a) {
            if (t == null) throw Error("The argument must be a React element, but you passed " + t + ".");
            var n = Ec({}, t.props),
                i = t.key;
            if (e != null)
                for (l in e.key !== void 0 && (i = "" + e.key), e) !Ac.call(e, l) || l === "key" || l === "__self" || l === "__source" || l === "ref" && e.ref === void 0 || (n[l] = e[l]);
            var l = arguments.length - 2;
            if (l === 1) n.children = a;
            else if (1 < l) {
                for (var u = Array(l), s = 0; s < l; s++) u[s] = arguments[s + 2];
                n.children = u
            }
            return bs(t.type, i, n)
        };
        U.createContext = function(t) {
            return t = {
                $$typeof: Pp,
                _currentValue: t,
                _currentValue2: t,
                _threadCount: 0,
                Provider: null,
                Consumer: null
            }, t.Provider = t, t.Consumer = {
                $$typeof: Fp,
                _context: t
            }, t
        };
        U.createElement = function(t, e, a) {
            var n, i = {},
                l = null;
            if (e != null)
                for (n in e.key !== void 0 && (l = "" + e.key), e) Ac.call(e, n) && n !== "key" && n !== "__self" && n !== "__source" && (i[n] = e[n]);
            var u = arguments.length - 2;
            if (u === 1) i.children = a;
            else if (1 < u) {
                for (var s = Array(u), r = 0; r < u; r++) s[r] = arguments[r + 2];
                i.children = s
            }
            if (t && t.defaultProps)
                for (n in u = t.defaultProps, u) i[n] === void 0 && (i[n] = u[n]);
            return bs(t, l, i)
        };
        U.createRef = function() {
            return {
                current: null
            }
        };
        U.forwardRef = function(t) {
            return {
                $$typeof: $p,
                render: t
            }
        };
        U.isValidElement = Ss;
        U.lazy = function(t) {
            return {
                $$typeof: Sc,
                _payload: {
                    _status: -1,
                    _result: t
                },
                _init: l0
            }
        };
        U.memo = function(t, e) {
            return {
                $$typeof: Ip,
                type: t,
                compare: e === void 0 ? null : e
            }
        };
        U.startTransition = function(t) {
            var e = $.T,
                a = {};
            $.T = a;
            try {
                var n = t(),
                    i = $.S;
                i !== null && i(a, n), typeof n == "object" && n !== null && typeof n.then == "function" && n.then(ps, bc)
            } catch (l) {
                bc(l)
            } finally {
                e !== null && a.types !== null && (e.types = a.types), $.T = e
            }
        };
        U.unstable_useCacheRefresh = function() {
            return $.H.useCacheRefresh()
        };
        U.use = function(t) {
            return $.H.use(t)
        };
        U.useActionState = function(t, e, a) {
            return $.H.useActionState(t, e, a)
        };
        U.useCallback = function(t, e) {
            return $.H.useCallback(t, e)
        };
        U.useContext = function(t) {
            return $.H.useContext(t)
        };
        U.useDebugValue = function() {};
        U.useDeferredValue = function(t, e) {
            return $.H.useDeferredValue(t, e)
        };
        U.useEffect = function(t, e) {
            return $.H.useEffect(t, e)
        };
        U.useEffectEvent = function(t) {
            return $.H.useEffectEvent(t)
        };
        U.useId = function() {
            return $.H.useId()
        };
        U.useImperativeHandle = function(t, e, a) {
            return $.H.useImperativeHandle(t, e, a)
        };
        U.useInsertionEffect = function(t, e) {
            return $.H.useInsertionEffect(t, e)
        };
        U.useLayoutEffect = function(t, e) {
            return $.H.useLayoutEffect(t, e)
        };
        U.useMemo = function(t, e) {
            return $.H.useMemo(t, e)
        };
        U.useOptimistic = function(t, e) {
            return $.H.useOptimistic(t, e)
        };
        U.useReducer = function(t, e, a) {
            return $.H.useReducer(t, e, a)
        };
        U.useRef = function(t) {
            return $.H.useRef(t)
        };
        U.useState = function(t) {
            return $.H.useState(t)
        };
        U.useSyncExternalStore = function(t, e, a) {
            return $.H.useSyncExternalStore(t, e, a)
        };
        U.useTransition = function() {
            return $.H.useTransition()
        };
        U.version = "19.2.6"
    });
    var tn = ve((pg, wc) => {
        "use strict";
        wc.exports = xc()
    });
    var Cc = ve(Ut => {
        "use strict";
        var s0 = tn();

        function zc(t) {
            var e = "https://react.dev/errors/" + t;
            if (1 < arguments.length) {
                e += "?args[]=" + encodeURIComponent(arguments[1]);
                for (var a = 2; a < arguments.length; a++) e += "&args[]=" + encodeURIComponent(arguments[a])
            }
            return "Minified React error #" + t + "; visit " + e + " for the full message or use the non-minified dev environment for full errors and additional helpful warnings."
        }

        function Fe() {}
        var Ot = {
                d: {
                    f: Fe,
                    r: function() {
                        throw Error(zc(522))
                    },
                    D: Fe,
                    C: Fe,
                    L: Fe,
                    m: Fe,
                    X: Fe,
                    S: Fe,
                    M: Fe
                },
                p: 0,
                findDOMNode: null
            },
            r0 = Symbol.for("react.portal");

        function o0(t, e, a) {
            var n = 3 < arguments.length && arguments[3] !== void 0 ? arguments[3] : null;
            return {
                $$typeof: r0,
                key: n == null ? null : "" + n,
                children: t,
                containerInfo: e,
                implementation: a
            }
        }
        var $n = s0.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

        function ll(t, e) {
            if (t === "font") return "";
            if (typeof e == "string") return e === "use-credentials" ? e : ""
        }
        Ut.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = Ot;
        Ut.createPortal = function(t, e) {
            var a = 2 < arguments.length && arguments[2] !== void 0 ? arguments[2] : null;
            if (!e || e.nodeType !== 1 && e.nodeType !== 9 && e.nodeType !== 11) throw Error(zc(299));
            return o0(t, e, null, a)
        };
        Ut.flushSync = function(t) {
            var e = $n.T,
                a = Ot.p;
            try {
                if ($n.T = null, Ot.p = 2, t) return t()
            } finally {
                $n.T = e, Ot.p = a, Ot.d.f()
            }
        };
        Ut.preconnect = function(t, e) {
            typeof t == "string" && (e ? (e = e.crossOrigin, e = typeof e == "string" ? e === "use-credentials" ? e : "" : void 0) : e = null, Ot.d.C(t, e))
        };
        Ut.prefetchDNS = function(t) {
            typeof t == "string" && Ot.d.D(t)
        };
        Ut.preinit = function(t, e) {
            if (typeof t == "string" && e && typeof e.as == "string") {
                var a = e.as,
                    n = ll(a, e.crossOrigin),
                    i = typeof e.integrity == "string" ? e.integrity : void 0,
                    l = typeof e.fetchPriority == "string" ? e.fetchPriority : void 0;
                a === "style" ? Ot.d.S(t, typeof e.precedence == "string" ? e.precedence : void 0, {
                    crossOrigin: n,
                    integrity: i,
                    fetchPriority: l
                }) : a === "script" && Ot.d.X(t, {
                    crossOrigin: n,
                    integrity: i,
                    fetchPriority: l,
                    nonce: typeof e.nonce == "string" ? e.nonce : void 0
                })
            }
        };
        Ut.preinitModule = function(t, e) {
            if (typeof t == "string")
                if (typeof e == "object" && e !== null) {
                    if (e.as == null || e.as === "script") {
                        var a = ll(e.as, e.crossOrigin);
                        Ot.d.M(t, {
                            crossOrigin: a,
                            integrity: typeof e.integrity == "string" ? e.integrity : void 0,
                            nonce: typeof e.nonce == "string" ? e.nonce : void 0
                        })
                    }
                } else e == null && Ot.d.M(t)
        };
        Ut.preload = function(t, e) {
            if (typeof t == "string" && typeof e == "object" && e !== null && typeof e.as == "string") {
                var a = e.as,
                    n = ll(a, e.crossOrigin);
                Ot.d.L(t, a, {
                    crossOrigin: n,
                    integrity: typeof e.integrity == "string" ? e.integrity : void 0,
                    nonce: typeof e.nonce == "string" ? e.nonce : void 0,
                    type: typeof e.type == "string" ? e.type : void 0,
                    fetchPriority: typeof e.fetchPriority == "string" ? e.fetchPriority : void 0,
                    referrerPolicy: typeof e.referrerPolicy == "string" ? e.referrerPolicy : void 0,
                    imageSrcSet: typeof e.imageSrcSet == "string" ? e.imageSrcSet : void 0,
                    imageSizes: typeof e.imageSizes == "string" ? e.imageSizes : void 0,
                    media: typeof e.media == "string" ? e.media : void 0
                })
            }
        };
        Ut.preloadModule = function(t, e) {
            if (typeof t == "string")
                if (e) {
                    var a = ll(e.as, e.crossOrigin);
                    Ot.d.m(t, {
                        as: typeof e.as == "string" && e.as !== "script" ? e.as : void 0,
                        crossOrigin: a,
                        integrity: typeof e.integrity == "string" ? e.integrity : void 0
                    })
                } else Ot.d.m(t)
        };
        Ut.requestFormReset = function(t) {
            Ot.d.r(t)
        };
        Ut.unstable_batchedUpdates = function(t, e) {
            return t(e)
        };
        Ut.useFormState = function(t, e, a) {
            return $n.H.useFormState(t, e, a)
        };
        Ut.useFormStatus = function() {
            return $n.H.useHostTransitionStatus()
        };
        Ut.version = "19.2.6"
    });
    var Oc = ve((vg, Rc) => {
        "use strict";

        function Dc() {
            if (!(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ > "u" || typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE != "function")) try {
                __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(Dc)
            } catch (t) {
                console.error(t)
            }
        }
        Dc(), Rc.exports = Cc()
    });
    var Xm = ve(Du => {
        "use strict";
        var vt = pc(),
            ld = tn(),
            c0 = Oc();

        function T(t) {
            var e = "https://react.dev/errors/" + t;
            if (1 < arguments.length) {
                e += "?args[]=" + encodeURIComponent(arguments[1]);
                for (var a = 2; a < arguments.length; a++) e += "&args[]=" + encodeURIComponent(arguments[a])
            }
            return "Minified React error #" + t + "; visit " + e + " for the full message or use the non-minified dev environment for full errors and additional helpful warnings."
        }

        function ud(t) {
            return !(!t || t.nodeType !== 1 && t.nodeType !== 9 && t.nodeType !== 11)
        }

        function Hi(t) {
            var e = t,
                a = t;
            if (t.alternate)
                for (; e.return;) e = e.return;
            else {
                t = e;
                do e = t, (e.flags & 4098) !== 0 && (a = e.return), t = e.return; while (t)
            }
            return e.tag === 3 ? a : null
        }

        function sd(t) {
            if (t.tag === 13) {
                var e = t.memoizedState;
                if (e === null && (t = t.alternate, t !== null && (e = t.memoizedState)), e !== null) return e.dehydrated
            }
            return null
        }

        function rd(t) {
            if (t.tag === 31) {
                var e = t.memoizedState;
                if (e === null && (t = t.alternate, t !== null && (e = t.memoizedState)), e !== null) return e.dehydrated
            }
            return null
        }

        function Uc(t) {
            if (Hi(t) !== t) throw Error(T(188))
        }

        function f0(t) {
            var e = t.alternate;
            if (!e) {
                if (e = Hi(t), e === null) throw Error(T(188));
                return e !== t ? null : t
            }
            for (var a = t, n = e;;) {
                var i = a.return;
                if (i === null) break;
                var l = i.alternate;
                if (l === null) {
                    if (n = i.return, n !== null) {
                        a = n;
                        continue
                    }
                    break
                }
                if (i.child === l.child) {
                    for (l = i.child; l;) {
                        if (l === a) return Uc(i), t;
                        if (l === n) return Uc(i), e;
                        l = l.sibling
                    }
                    throw Error(T(188))
                }
                if (a.return !== n.return) a = i, n = l;
                else {
                    for (var u = !1, s = i.child; s;) {
                        if (s === a) {
                            u = !0, a = i, n = l;
                            break
                        }
                        if (s === n) {
                            u = !0, n = i, a = l;
                            break
                        }
                        s = s.sibling
                    }
                    if (!u) {
                        for (s = l.child; s;) {
                            if (s === a) {
                                u = !0, a = l, n = i;
                                break
                            }
                            if (s === n) {
                                u = !0, n = l, a = i;
                                break
                            }
                            s = s.sibling
                        }
                        if (!u) throw Error(T(189))
                    }
                }
                if (a.alternate !== n) throw Error(T(190))
            }
            if (a.tag !== 3) throw Error(T(188));
            return a.stateNode.current === a ? t : e
        }

        function od(t) {
            var e = t.tag;
            if (e === 5 || e === 26 || e === 27 || e === 6) return t;
            for (t = t.child; t !== null;) {
                if (e = od(t), e !== null) return e;
                t = t.sibling
            }
            return null
        }
        var tt = Object.assign,
            d0 = Symbol.for("react.element"),
            ul = Symbol.for("react.transitional.element"),
            li = Symbol.for("react.portal"),
            sn = Symbol.for("react.fragment"),
            cd = Symbol.for("react.strict_mode"),
            tr = Symbol.for("react.profiler"),
            fd = Symbol.for("react.consumer"),
            Be = Symbol.for("react.context"),
            Fr = Symbol.for("react.forward_ref"),
            er = Symbol.for("react.suspense"),
            ar = Symbol.for("react.suspense_list"),
            Pr = Symbol.for("react.memo"),
            Pe = Symbol.for("react.lazy"),
            nr = Symbol.for("react.activity"),
            h0 = Symbol.for("react.memo_cache_sentinel"),
            _c = Symbol.iterator;

        function Wn(t) {
            return t === null || typeof t != "object" ? null : (t = _c && t[_c] || t["@@iterator"], typeof t == "function" ? t : null)
        }
        var m0 = Symbol.for("react.client.reference");

        function ir(t) {
            if (t == null) return null;
            if (typeof t == "function") return t.$$typeof === m0 ? null : t.displayName || t.name || null;
            if (typeof t == "string") return t;
            switch (t) {
                case sn:
                    return "Fragment";
                case tr:
                    return "Profiler";
                case cd:
                    return "StrictMode";
                case er:
                    return "Suspense";
                case ar:
                    return "SuspenseList";
                case nr:
                    return "Activity"
            }
            if (typeof t == "object") switch (t.$$typeof) {
                case li:
                    return "Portal";
                case Be:
                    return t.displayName || "Context";
                case fd:
                    return (t._context.displayName || "Context") + ".Consumer";
                case Fr:
                    var e = t.render;
                    return t = t.displayName, t || (t = e.displayName || e.name || "", t = t !== "" ? "ForwardRef(" + t + ")" : "ForwardRef"), t;
                case Pr:
                    return e = t.displayName || null, e !== null ? e : ir(t.type) || "Memo";
                case Pe:
                    e = t._payload, t = t._init;
                    try {
                        return ir(t(e))
                    } catch {}
            }
            return null
        }
        var ui = Array.isArray,
            D = ld.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,
            Y = c0.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,
            _a = {
                pending: !1,
                data: null,
                method: null,
                action: null
            },
            lr = [],
            rn = -1;

        function Me(t) {
            return {
                current: t
            }
        }

        function St(t) {
            0 > rn || (t.current = lr[rn], lr[rn] = null, rn--)
        }

        function P(t, e) {
            rn++, lr[rn] = t.current, t.current = e
        }
        var Ee = Me(null),
            Mi = Me(null),
            sa = Me(null),
            Ll = Me(null);

        function Gl(t, e) {
            switch (P(sa, e), P(Mi, t), P(Ee, null), e.nodeType) {
                case 9:
                case 11:
                    t = (t = e.documentElement) && (t = t.namespaceURI) ? Vf(t) : 0;
                    break;
                default:
                    if (t = e.tagName, e = e.namespaceURI) e = Vf(e), t = Rm(e, t);
                    else switch (t) {
                        case "svg":
                            t = 1;
                            break;
                        case "math":
                            t = 2;
                            break;
                        default:
                            t = 0
                    }
            }
            St(Ee), P(Ee, t)
        }

        function xn() {
            St(Ee), St(Mi), St(sa)
        }

        function ur(t) {
            t.memoizedState !== null && P(Ll, t);
            var e = Ee.current,
                a = Rm(e, t.type);
            e !== a && (P(Mi, t), P(Ee, a))
        }

        function Yl(t) {
            Mi.current === t && (St(Ee), St(Mi)), Ll.current === t && (St(Ll), _i._currentValue = _a)
        }
        var Ts, Bc;

        function Da(t) {
            if (Ts === void 0) try {
                throw Error()
            } catch (a) {
                var e = a.stack.trim().match(/\n( *(at )?)/);
                Ts = e && e[1] || "", Bc = -1 < a.stack.indexOf(`
    at`) ? " (<anonymous>)" : -1 < a.stack.indexOf("@") ? "@unknown:0:0" : ""
            }
            return `
` + Ts + t + Bc
        }
        var Es = !1;

        function Ms(t, e) {
            if (!t || Es) return "";
            Es = !0;
            var a = Error.prepareStackTrace;
            Error.prepareStackTrace = void 0;
            try {
                var n = {
                    DetermineComponentFrameRoot: function() {
                        try {
                            if (e) {
                                var h = function() {
                                    throw Error()
                                };
                                if (Object.defineProperty(h.prototype, "props", {
                                        set: function() {
                                            throw Error()
                                        }
                                    }), typeof Reflect == "object" && Reflect.construct) {
                                    try {
                                        Reflect.construct(h, [])
                                    } catch (p) {
                                        var c = p
                                    }
                                    Reflect.construct(t, [], h)
                                } else {
                                    try {
                                        h.call()
                                    } catch (p) {
                                        c = p
                                    }
                                    t.call(h.prototype)
                                }
                            } else {
                                try {
                                    throw Error()
                                } catch (p) {
                                    c = p
                                }(h = t()) && typeof h.catch == "function" && h.catch(function() {})
                            }
                        } catch (p) {
                            if (p && c && typeof p.stack == "string") return [p.stack, c.stack]
                        }
                        return [null, null]
                    }
                };
                n.DetermineComponentFrameRoot.displayName = "DetermineComponentFrameRoot";
                var i = Object.getOwnPropertyDescriptor(n.DetermineComponentFrameRoot, "name");
                i && i.configurable && Object.defineProperty(n.DetermineComponentFrameRoot, "name", {
                    value: "DetermineComponentFrameRoot"
                });
                var l = n.DetermineComponentFrameRoot(),
                    u = l[0],
                    s = l[1];
                if (u && s) {
                    var r = u.split(`
`),
                        o = s.split(`
`);
                    for (i = n = 0; n < r.length && !r[n].includes("DetermineComponentFrameRoot");) n++;
                    for (; i < o.length && !o[i].includes("DetermineComponentFrameRoot");) i++;
                    if (n === r.length || i === o.length)
                        for (n = r.length - 1, i = o.length - 1; 1 <= n && 0 <= i && r[n] !== o[i];) i--;
                    for (; 1 <= n && 0 <= i; n--, i--)
                        if (r[n] !== o[i]) {
                            if (n !== 1 || i !== 1)
                                do
                                    if (n--, i--, 0 > i || r[n] !== o[i]) {
                                        var d = `
` + r[n].replace(" at new ", " at ");
                                        return t.displayName && d.includes("<anonymous>") && (d = d.replace("<anonymous>", t.displayName)), d
                                    } while (1 <= n && 0 <= i);
                            break
                        }
                }
            } finally {
                Es = !1, Error.prepareStackTrace = a
            }
            return (a = t ? t.displayName || t.name : "") ? Da(a) : ""
        }

        function p0(t, e) {
            switch (t.tag) {
                case 26:
                case 27:
                case 5:
                    return Da(t.type);
                case 16:
                    return Da("Lazy");
                case 13:
                    return t.child !== e && e !== null ? Da("Suspense Fallback") : Da("Suspense");
                case 19:
                    return Da("SuspenseList");
                case 0:
                case 15:
                    return Ms(t.type, !1);
                case 11:
                    return Ms(t.type.render, !1);
                case 1:
                    return Ms(t.type, !0);
                case 31:
                    return Da("Activity");
                default:
                    return ""
            }
        }

        function Nc(t) {
            try {
                var e = "",
                    a = null;
                do e += p0(t, a), a = t, t = t.return; while (t);
                return e
            } catch (n) {
                return `
Error generating stack: ` + n.message + `
` + n.stack
            }
        }
        var sr = Object.prototype.hasOwnProperty,
            $r = vt.unstable_scheduleCallback,
            ks = vt.unstable_cancelCallback,
            y0 = vt.unstable_shouldYield,
            v0 = vt.unstable_requestPaint,
            Kt = vt.unstable_now,
            g0 = vt.unstable_getCurrentPriorityLevel,
            dd = vt.unstable_ImmediatePriority,
            hd = vt.unstable_UserBlockingPriority,
            Vl = vt.unstable_NormalPriority,
            b0 = vt.unstable_LowPriority,
            md = vt.unstable_IdlePriority,
            S0 = vt.log,
            T0 = vt.unstable_setDisableYieldValue,
            qi = null,
            Jt = null;

        function aa(t) {
            if (typeof S0 == "function" && T0(t), Jt && typeof Jt.setStrictMode == "function") try {
                Jt.setStrictMode(qi, t)
            } catch {}
        }
        var Ft = Math.clz32 ? Math.clz32 : k0,
            E0 = Math.log,
            M0 = Math.LN2;

        function k0(t) {
            return t >>>= 0, t === 0 ? 32 : 31 - (E0(t) / M0 | 0) | 0
        }
        var sl = 256,
            rl = 262144,
            ol = 4194304;

        function Ra(t) {
            var e = t & 42;
            if (e !== 0) return e;
            switch (t & -t) {
                case 1:
                    return 1;
                case 2:
                    return 2;
                case 4:
                    return 4;
                case 8:
                    return 8;
                case 16:
                    return 16;
                case 32:
                    return 32;
                case 64:
                    return 64;
                case 128:
                    return 128;
                case 256:
                case 512:
                case 1024:
                case 2048:
                case 4096:
                case 8192:
                case 16384:
                case 32768:
                case 65536:
                case 131072:
                    return t & 261888;
                case 262144:
                case 524288:
                case 1048576:
                case 2097152:
                    return t & 3932160;
                case 4194304:
                case 8388608:
                case 16777216:
                case 33554432:
                    return t & 62914560;
                case 67108864:
                    return 67108864;
                case 134217728:
                    return 134217728;
                case 268435456:
                    return 268435456;
                case 536870912:
                    return 536870912;
                case 1073741824:
                    return 0;
                default:
                    return t
            }
        }

        function mu(t, e, a) {
            var n = t.pendingLanes;
            if (n === 0) return 0;
            var i = 0,
                l = t.suspendedLanes,
                u = t.pingedLanes;
            t = t.warmLanes;
            var s = n & 134217727;
            return s !== 0 ? (n = s & ~l, n !== 0 ? i = Ra(n) : (u &= s, u !== 0 ? i = Ra(u) : a || (a = s & ~t, a !== 0 && (i = Ra(a))))) : (s = n & ~l, s !== 0 ? i = Ra(s) : u !== 0 ? i = Ra(u) : a || (a = n & ~t, a !== 0 && (i = Ra(a)))), i === 0 ? 0 : e !== 0 && e !== i && (e & l) === 0 && (l = i & -i, a = e & -e, l >= a || l === 32 && (a & 4194048) !== 0) ? e : i
        }

        function Li(t, e) {
            return (t.pendingLanes & ~(t.suspendedLanes & ~t.pingedLanes) & e) === 0
        }

        function A0(t, e) {
            switch (t) {
                case 1:
                case 2:
                case 4:
                case 8:
                case 64:
                    return e + 250;
                case 16:
                case 32:
                case 128:
                case 256:
                case 512:
                case 1024:
                case 2048:
                case 4096:
                case 8192:
                case 16384:
                case 32768:
                case 65536:
                case 131072:
                case 262144:
                case 524288:
                case 1048576:
                case 2097152:
                    return e + 5e3;
                case 4194304:
                case 8388608:
                case 16777216:
                case 33554432:
                    return -1;
                case 67108864:
                case 134217728:
                case 268435456:
                case 536870912:
                case 1073741824:
                    return -1;
                default:
                    return -1
            }
        }

        function pd() {
            var t = ol;
            return ol <<= 1, (ol & 62914560) === 0 && (ol = 4194304), t
        }

        function As(t) {
            for (var e = [], a = 0; 31 > a; a++) e.push(t);
            return e
        }

        function Gi(t, e) {
            t.pendingLanes |= e, e !== 268435456 && (t.suspendedLanes = 0, t.pingedLanes = 0, t.warmLanes = 0)
        }

        function x0(t, e, a, n, i, l) {
            var u = t.pendingLanes;
            t.pendingLanes = a, t.suspendedLanes = 0, t.pingedLanes = 0, t.warmLanes = 0, t.expiredLanes &= a, t.entangledLanes &= a, t.errorRecoveryDisabledLanes &= a, t.shellSuspendCounter = 0;
            var s = t.entanglements,
                r = t.expirationTimes,
                o = t.hiddenUpdates;
            for (a = u & ~a; 0 < a;) {
                var d = 31 - Ft(a),
                    h = 1 << d;
                s[d] = 0, r[d] = -1;
                var c = o[d];
                if (c !== null)
                    for (o[d] = null, d = 0; d < c.length; d++) {
                        var p = c[d];
                        p !== null && (p.lane &= -536870913)
                    }
                a &= ~h
            }
            n !== 0 && yd(t, n, 0), l !== 0 && i === 0 && t.tag !== 0 && (t.suspendedLanes |= l & ~(u & ~e))
        }

        function yd(t, e, a) {
            t.pendingLanes |= e, t.suspendedLanes &= ~e;
            var n = 31 - Ft(e);
            t.entangledLanes |= e, t.entanglements[n] = t.entanglements[n] | 1073741824 | a & 261930
        }

        function vd(t, e) {
            var a = t.entangledLanes |= e;
            for (t = t.entanglements; a;) {
                var n = 31 - Ft(a),
                    i = 1 << n;
                i & e | t[n] & e && (t[n] |= e), a &= ~i
            }
        }

        function gd(t, e) {
            var a = e & -e;
            return a = (a & 42) !== 0 ? 1 : Wr(a), (a & (t.suspendedLanes | e)) !== 0 ? 0 : a
        }

        function Wr(t) {
            switch (t) {
                case 2:
                    t = 1;
                    break;
                case 8:
                    t = 4;
                    break;
                case 32:
                    t = 16;
                    break;
                case 256:
                case 512:
                case 1024:
                case 2048:
                case 4096:
                case 8192:
                case 16384:
                case 32768:
                case 65536:
                case 131072:
                case 262144:
                case 524288:
                case 1048576:
                case 2097152:
                case 4194304:
                case 8388608:
                case 16777216:
                case 33554432:
                    t = 128;
                    break;
                case 268435456:
                    t = 134217728;
                    break;
                default:
                    t = 0
            }
            return t
        }

        function Ir(t) {
            return t &= -t, 2 < t ? 8 < t ? (t & 134217727) !== 0 ? 32 : 268435456 : 8 : 2
        }

        function bd() {
            var t = Y.p;
            return t !== 0 ? t : (t = window.event, t === void 0 ? 32 : Vm(t.type))
        }

        function Hc(t, e) {
            var a = Y.p;
            try {
                return Y.p = t, e()
            } finally {
                Y.p = a
            }
        }
        var Sa = Math.random().toString(36).slice(2),
            kt = "__reactFiber$" + Sa,
            Yt = "__reactProps$" + Sa,
            Hn = "__reactContainer$" + Sa,
            rr = "__reactEvents$" + Sa,
            w0 = "__reactListeners$" + Sa,
            z0 = "__reactHandles$" + Sa,
            qc = "__reactResources$" + Sa,
            Yi = "__reactMarker$" + Sa;

        function to(t) {
            delete t[kt], delete t[Yt], delete t[rr], delete t[w0], delete t[z0]
        }

        function on(t) {
            var e = t[kt];
            if (e) return e;
            for (var a = t.parentNode; a;) {
                if (e = a[Hn] || a[kt]) {
                    if (a = e.alternate, e.child !== null || a !== null && a.child !== null)
                        for (t = Kf(t); t !== null;) {
                            if (a = t[kt]) return a;
                            t = Kf(t)
                        }
                    return e
                }
                t = a, a = t.parentNode
            }
            return null
        }

        function qn(t) {
            if (t = t[kt] || t[Hn]) {
                var e = t.tag;
                if (e === 5 || e === 6 || e === 13 || e === 31 || e === 26 || e === 27 || e === 3) return t
            }
            return null
        }

        function si(t) {
            var e = t.tag;
            if (e === 5 || e === 26 || e === 27 || e === 6) return t.stateNode;
            throw Error(T(33))
        }

        function bn(t) {
            var e = t[qc];
            return e || (e = t[qc] = {
                hoistableStyles: new Map,
                hoistableScripts: new Map
            }), e
        }

        function bt(t) {
            t[Yi] = !0
        }
        var Sd = new Set,
            Td = {};

        function Qa(t, e) {
            wn(t, e), wn(t + "Capture", e)
        }

        function wn(t, e) {
            for (Td[t] = e, t = 0; t < e.length; t++) Sd.add(e[t])
        }
        var C0 = RegExp("^[:A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD][:A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*$"),
            Lc = {},
            Gc = {};

        function D0(t) {
            return sr.call(Gc, t) ? !0 : sr.call(Lc, t) ? !1 : C0.test(t) ? Gc[t] = !0 : (Lc[t] = !0, !1)
        }

        function kl(t, e, a) {
            if (D0(e))
                if (a === null) t.removeAttribute(e);
                else {
                    switch (typeof a) {
                        case "undefined":
                        case "function":
                        case "symbol":
                            t.removeAttribute(e);
                            return;
                        case "boolean":
                            var n = e.toLowerCase().slice(0, 5);
                            if (n !== "data-" && n !== "aria-") {
                                t.removeAttribute(e);
                                return
                            }
                    }
                    t.setAttribute(e, "" + a)
                }
        }

        function cl(t, e, a) {
            if (a === null) t.removeAttribute(e);
            else {
                switch (typeof a) {
                    case "undefined":
                    case "function":
                    case "symbol":
                    case "boolean":
                        t.removeAttribute(e);
                        return
                }
                t.setAttribute(e, "" + a)
            }
        }

        function ze(t, e, a, n) {
            if (n === null) t.removeAttribute(a);
            else {
                switch (typeof n) {
                    case "undefined":
                    case "function":
                    case "symbol":
                    case "boolean":
                        t.removeAttribute(a);
                        return
                }
                t.setAttributeNS(e, a, "" + n)
            }
        }

        function ne(t) {
            switch (typeof t) {
                case "bigint":
                case "boolean":
                case "number":
                case "string":
                case "undefined":
                    return t;
                case "object":
                    return t;
                default:
                    return ""
            }
        }

        function Ed(t) {
            var e = t.type;
            return (t = t.nodeName) && t.toLowerCase() === "input" && (e === "checkbox" || e === "radio")
        }

        function R0(t, e, a) {
            var n = Object.getOwnPropertyDescriptor(t.constructor.prototype, e);
            if (!t.hasOwnProperty(e) && typeof n < "u" && typeof n.get == "function" && typeof n.set == "function") {
                var i = n.get,
                    l = n.set;
                return Object.defineProperty(t, e, {
                    configurable: !0,
                    get: function() {
                        return i.call(this)
                    },
                    set: function(u) {
                        a = "" + u, l.call(this, u)
                    }
                }), Object.defineProperty(t, e, {
                    enumerable: n.enumerable
                }), {
                    getValue: function() {
                        return a
                    },
                    setValue: function(u) {
                        a = "" + u
                    },
                    stopTracking: function() {
                        t._valueTracker = null, delete t[e]
                    }
                }
            }
        }

        function or(t) {
            if (!t._valueTracker) {
                var e = Ed(t) ? "checked" : "value";
                t._valueTracker = R0(t, e, "" + t[e])
            }
        }

        function Md(t) {
            if (!t) return !1;
            var e = t._valueTracker;
            if (!e) return !0;
            var a = e.getValue(),
                n = "";
            return t && (n = Ed(t) ? t.checked ? "true" : "false" : t.value), t = n, t !== a ? (e.setValue(t), !0) : !1
        }

        function jl(t) {
            if (t = t || (typeof document < "u" ? document : void 0), typeof t > "u") return null;
            try {
                return t.activeElement || t.body
            } catch {
                return t.body
            }
        }
        var O0 = /[\n"\\]/g;

        function ue(t) {
            return t.replace(O0, function(e) {
                return "\\" + e.charCodeAt(0).toString(16) + " "
            })
        }

        function cr(t, e, a, n, i, l, u, s) {
            t.name = "", u != null && typeof u != "function" && typeof u != "symbol" && typeof u != "boolean" ? t.type = u : t.removeAttribute("type"), e != null ? u === "number" ? (e === 0 && t.value === "" || t.value != e) && (t.value = "" + ne(e)) : t.value !== "" + ne(e) && (t.value = "" + ne(e)) : u !== "submit" && u !== "reset" || t.removeAttribute("value"), e != null ? fr(t, u, ne(e)) : a != null ? fr(t, u, ne(a)) : n != null && t.removeAttribute("value"), i == null && l != null && (t.defaultChecked = !!l), i != null && (t.checked = i && typeof i != "function" && typeof i != "symbol"), s != null && typeof s != "function" && typeof s != "symbol" && typeof s != "boolean" ? t.name = "" + ne(s) : t.removeAttribute("name")
        }

        function kd(t, e, a, n, i, l, u, s) {
            if (l != null && typeof l != "function" && typeof l != "symbol" && typeof l != "boolean" && (t.type = l), e != null || a != null) {
                if (!(l !== "submit" && l !== "reset" || e != null)) {
                    or(t);
                    return
                }
                a = a != null ? "" + ne(a) : "", e = e != null ? "" + ne(e) : a, s || e === t.value || (t.value = e), t.defaultValue = e
            }
            n = n ?? i, n = typeof n != "function" && typeof n != "symbol" && !!n, t.checked = s ? t.checked : !!n, t.defaultChecked = !!n, u != null && typeof u != "function" && typeof u != "symbol" && typeof u != "boolean" && (t.name = u), or(t)
        }

        function fr(t, e, a) {
            e === "number" && jl(t.ownerDocument) === t || t.defaultValue === "" + a || (t.defaultValue = "" + a)
        }

        function Sn(t, e, a, n) {
            if (t = t.options, e) {
                e = {};
                for (var i = 0; i < a.length; i++) e["$" + a[i]] = !0;
                for (a = 0; a < t.length; a++) i = e.hasOwnProperty("$" + t[a].value), t[a].selected !== i && (t[a].selected = i), i && n && (t[a].defaultSelected = !0)
            } else {
                for (a = "" + ne(a), e = null, i = 0; i < t.length; i++) {
                    if (t[i].value === a) {
                        t[i].selected = !0, n && (t[i].defaultSelected = !0);
                        return
                    }
                    e !== null || t[i].disabled || (e = t[i])
                }
                e !== null && (e.selected = !0)
            }
        }

        function Ad(t, e, a) {
            if (e != null && (e = "" + ne(e), e !== t.value && (t.value = e), a == null)) {
                t.defaultValue !== e && (t.defaultValue = e);
                return
            }
            t.defaultValue = a != null ? "" + ne(a) : ""
        }

        function xd(t, e, a, n) {
            if (e == null) {
                if (n != null) {
                    if (a != null) throw Error(T(92));
                    if (ui(n)) {
                        if (1 < n.length) throw Error(T(93));
                        n = n[0]
                    }
                    a = n
                }
                a == null && (a = ""), e = a
            }
            a = ne(e), t.defaultValue = a, n = t.textContent, n === a && n !== "" && n !== null && (t.value = n), or(t)
        }

        function zn(t, e) {
            if (e) {
                var a = t.firstChild;
                if (a && a === t.lastChild && a.nodeType === 3) {
                    a.nodeValue = e;
                    return
                }
            }
            t.textContent = e
        }
        var U0 = new Set("animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth boxFlex boxFlexGroup boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan gridRowStart gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight opacity order orphans scale tabSize widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth MozAnimationIterationCount MozBoxFlex MozBoxFlexGroup MozLineClamp msAnimationIterationCount msFlex msZoom msFlexGrow msFlexNegative msFlexOrder msFlexPositive msFlexShrink msGridColumn msGridColumnSpan msGridRow msGridRowSpan WebkitAnimationIterationCount WebkitBoxFlex WebKitBoxFlexGroup WebkitBoxOrdinalGroup WebkitColumnCount WebkitColumns WebkitFlex WebkitFlexGrow WebkitFlexPositive WebkitFlexShrink WebkitLineClamp".split(" "));

        function Yc(t, e, a) {
            var n = e.indexOf("--") === 0;
            a == null || typeof a == "boolean" || a === "" ? n ? t.setProperty(e, "") : e === "float" ? t.cssFloat = "" : t[e] = "" : n ? t.setProperty(e, a) : typeof a != "number" || a === 0 || U0.has(e) ? e === "float" ? t.cssFloat = a : t[e] = ("" + a).trim() : t[e] = a + "px"
        }

        function wd(t, e, a) {
            if (e != null && typeof e != "object") throw Error(T(62));
            if (t = t.style, a != null) {
                for (var n in a) !a.hasOwnProperty(n) || e != null && e.hasOwnProperty(n) || (n.indexOf("--") === 0 ? t.setProperty(n, "") : n === "float" ? t.cssFloat = "" : t[n] = "");
                for (var i in e) n = e[i], e.hasOwnProperty(i) && a[i] !== n && Yc(t, i, n)
            } else
                for (var l in e) e.hasOwnProperty(l) && Yc(t, l, e[l])
        }

        function eo(t) {
            if (t.indexOf("-") === -1) return !1;
            switch (t) {
                case "annotation-xml":
                case "color-profile":
                case "font-face":
                case "font-face-src":
                case "font-face-uri":
                case "font-face-format":
                case "font-face-name":
                case "missing-glyph":
                    return !1;
                default:
                    return !0
            }
        }
        var _0 = new Map([
                ["acceptCharset", "accept-charset"],
                ["htmlFor", "for"],
                ["httpEquiv", "http-equiv"],
                ["crossOrigin", "crossorigin"],
                ["accentHeight", "accent-height"],
                ["alignmentBaseline", "alignment-baseline"],
                ["arabicForm", "arabic-form"],
                ["baselineShift", "baseline-shift"],
                ["capHeight", "cap-height"],
                ["clipPath", "clip-path"],
                ["clipRule", "clip-rule"],
                ["colorInterpolation", "color-interpolation"],
                ["colorInterpolationFilters", "color-interpolation-filters"],
                ["colorProfile", "color-profile"],
                ["colorRendering", "color-rendering"],
                ["dominantBaseline", "dominant-baseline"],
                ["enableBackground", "enable-background"],
                ["fillOpacity", "fill-opacity"],
                ["fillRule", "fill-rule"],
                ["floodColor", "flood-color"],
                ["floodOpacity", "flood-opacity"],
                ["fontFamily", "font-family"],
                ["fontSize", "font-size"],
                ["fontSizeAdjust", "font-size-adjust"],
                ["fontStretch", "font-stretch"],
                ["fontStyle", "font-style"],
                ["fontVariant", "font-variant"],
                ["fontWeight", "font-weight"],
                ["glyphName", "glyph-name"],
                ["glyphOrientationHorizontal", "glyph-orientation-horizontal"],
                ["glyphOrientationVertical", "glyph-orientation-vertical"],
                ["horizAdvX", "horiz-adv-x"],
                ["horizOriginX", "horiz-origin-x"],
                ["imageRendering", "image-rendering"],
                ["letterSpacing", "letter-spacing"],
                ["lightingColor", "lighting-color"],
                ["markerEnd", "marker-end"],
                ["markerMid", "marker-mid"],
                ["markerStart", "marker-start"],
                ["overlinePosition", "overline-position"],
                ["overlineThickness", "overline-thickness"],
                ["paintOrder", "paint-order"],
                ["panose-1", "panose-1"],
                ["pointerEvents", "pointer-events"],
                ["renderingIntent", "rendering-intent"],
                ["shapeRendering", "shape-rendering"],
                ["stopColor", "stop-color"],
                ["stopOpacity", "stop-opacity"],
                ["strikethroughPosition", "strikethrough-position"],
                ["strikethroughThickness", "strikethrough-thickness"],
                ["strokeDasharray", "stroke-dasharray"],
                ["strokeDashoffset", "stroke-dashoffset"],
                ["strokeLinecap", "stroke-linecap"],
                ["strokeLinejoin", "stroke-linejoin"],
                ["strokeMiterlimit", "stroke-miterlimit"],
                ["strokeOpacity", "stroke-opacity"],
                ["strokeWidth", "stroke-width"],
                ["textAnchor", "text-anchor"],
                ["textDecoration", "text-decoration"],
                ["textRendering", "text-rendering"],
                ["transformOrigin", "transform-origin"],
                ["underlinePosition", "underline-position"],
                ["underlineThickness", "underline-thickness"],
                ["unicodeBidi", "unicode-bidi"],
                ["unicodeRange", "unicode-range"],
                ["unitsPerEm", "units-per-em"],
                ["vAlphabetic", "v-alphabetic"],
                ["vHanging", "v-hanging"],
                ["vIdeographic", "v-ideographic"],
                ["vMathematical", "v-mathematical"],
                ["vectorEffect", "vector-effect"],
                ["vertAdvY", "vert-adv-y"],
                ["vertOriginX", "vert-origin-x"],
                ["vertOriginY", "vert-origin-y"],
                ["wordSpacing", "word-spacing"],
                ["writingMode", "writing-mode"],
                ["xmlnsXlink", "xmlns:xlink"],
                ["xHeight", "x-height"]
            ]),
            B0 = /^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:/i;

        function Al(t) {
            return B0.test("" + t) ? "javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')" : t
        }

        function Ne() {}
        var dr = null;

        function ao(t) {
            return t = t.target || t.srcElement || window, t.correspondingUseElement && (t = t.correspondingUseElement), t.nodeType === 3 ? t.parentNode : t
        }
        var cn = null,
            Tn = null;

        function Vc(t) {
            var e = qn(t);
            if (e && (t = e.stateNode)) {
                var a = t[Yt] || null;
                t: switch (t = e.stateNode, e.type) {
                    case "input":
                        if (cr(t, a.value, a.defaultValue, a.defaultValue, a.checked, a.defaultChecked, a.type, a.name), e = a.name, a.type === "radio" && e != null) {
                            for (a = t; a.parentNode;) a = a.parentNode;
                            for (a = a.querySelectorAll('input[name="' + ue("" + e) + '"][type="radio"]'), e = 0; e < a.length; e++) {
                                var n = a[e];
                                if (n !== t && n.form === t.form) {
                                    var i = n[Yt] || null;
                                    if (!i) throw Error(T(90));
                                    cr(n, i.value, i.defaultValue, i.defaultValue, i.checked, i.defaultChecked, i.type, i.name)
                                }
                            }
                            for (e = 0; e < a.length; e++) n = a[e], n.form === t.form && Md(n)
                        }
                        break t;
                    case "textarea":
                        Ad(t, a.value, a.defaultValue);
                        break t;
                    case "select":
                        e = a.value, e != null && Sn(t, !!a.multiple, e, !1)
                }
            }
        }
        var xs = !1;

        function zd(t, e, a) {
            if (xs) return t(e, a);
            xs = !0;
            try {
                var n = t(e);
                return n
            } finally {
                if (xs = !1, (cn !== null || Tn !== null) && (xu(), cn && (e = cn, t = Tn, Tn = cn = null, Vc(e), t)))
                    for (e = 0; e < t.length; e++) Vc(t[e])
            }
        }

        function ki(t, e) {
            var a = t.stateNode;
            if (a === null) return null;
            var n = a[Yt] || null;
            if (n === null) return null;
            a = n[e];
            t: switch (e) {
                case "onClick":
                case "onClickCapture":
                case "onDoubleClick":
                case "onDoubleClickCapture":
                case "onMouseDown":
                case "onMouseDownCapture":
                case "onMouseMove":
                case "onMouseMoveCapture":
                case "onMouseUp":
                case "onMouseUpCapture":
                case "onMouseEnter":
                    (n = !n.disabled) || (t = t.type, n = !(t === "button" || t === "input" || t === "select" || t === "textarea")), t = !n;
                    break t;
                default:
                    t = !1
            }
            if (t) return null;
            if (a && typeof a != "function") throw Error(T(231, e, typeof a));
            return a
        }
        var Ye = !(typeof window > "u" || typeof window.document > "u" || typeof window.document.createElement > "u"),
            hr = !1;
        if (Ye) try {
            en = {}, Object.defineProperty(en, "passive", {
                get: function() {
                    hr = !0
                }
            }), window.addEventListener("test", en, en), window.removeEventListener("test", en, en)
        } catch {
            hr = !1
        }
        var en, na = null,
            no = null,
            xl = null;

        function Cd() {
            if (xl) return xl;
            var t, e = no,
                a = e.length,
                n, i = "value" in na ? na.value : na.textContent,
                l = i.length;
            for (t = 0; t < a && e[t] === i[t]; t++);
            var u = a - t;
            for (n = 1; n <= u && e[a - n] === i[l - n]; n++);
            return xl = i.slice(t, 1 < n ? 1 - n : void 0)
        }

        function wl(t) {
            var e = t.keyCode;
            return "charCode" in t ? (t = t.charCode, t === 0 && e === 13 && (t = 13)) : t = e, t === 10 && (t = 13), 32 <= t || t === 13 ? t : 0
        }

        function fl() {
            return !0
        }

        function jc() {
            return !1
        }

        function Vt(t) {
            function e(a, n, i, l, u) {
                this._reactName = a, this._targetInst = i, this.type = n, this.nativeEvent = l, this.target = u, this.currentTarget = null;
                for (var s in t) t.hasOwnProperty(s) && (a = t[s], this[s] = a ? a(l) : l[s]);
                return this.isDefaultPrevented = (l.defaultPrevented != null ? l.defaultPrevented : l.returnValue === !1) ? fl : jc, this.isPropagationStopped = jc, this
            }
            return tt(e.prototype, {
                preventDefault: function() {
                    this.defaultPrevented = !0;
                    var a = this.nativeEvent;
                    a && (a.preventDefault ? a.preventDefault() : typeof a.returnValue != "unknown" && (a.returnValue = !1), this.isDefaultPrevented = fl)
                },
                stopPropagation: function() {
                    var a = this.nativeEvent;
                    a && (a.stopPropagation ? a.stopPropagation() : typeof a.cancelBubble != "unknown" && (a.cancelBubble = !0), this.isPropagationStopped = fl)
                },
                persist: function() {},
                isPersistent: fl
            }), e
        }
        var Xa = {
                eventPhase: 0,
                bubbles: 0,
                cancelable: 0,
                timeStamp: function(t) {
                    return t.timeStamp || Date.now()
                },
                defaultPrevented: 0,
                isTrusted: 0
            },
            pu = Vt(Xa),
            Vi = tt({}, Xa, {
                view: 0,
                detail: 0
            }),
            N0 = Vt(Vi),
            ws, zs, In, yu = tt({}, Vi, {
                screenX: 0,
                screenY: 0,
                clientX: 0,
                clientY: 0,
                pageX: 0,
                pageY: 0,
                ctrlKey: 0,
                shiftKey: 0,
                altKey: 0,
                metaKey: 0,
                getModifierState: io,
                button: 0,
                buttons: 0,
                relatedTarget: function(t) {
                    return t.relatedTarget === void 0 ? t.fromElement === t.srcElement ? t.toElement : t.fromElement : t.relatedTarget
                },
                movementX: function(t) {
                    return "movementX" in t ? t.movementX : (t !== In && (In && t.type === "mousemove" ? (ws = t.screenX - In.screenX, zs = t.screenY - In.screenY) : zs = ws = 0, In = t), ws)
                },
                movementY: function(t) {
                    return "movementY" in t ? t.movementY : zs
                }
            }),
            Qc = Vt(yu),
            H0 = tt({}, yu, {
                dataTransfer: 0
            }),
            q0 = Vt(H0),
            L0 = tt({}, Vi, {
                relatedTarget: 0
            }),
            Cs = Vt(L0),
            G0 = tt({}, Xa, {
                animationName: 0,
                elapsedTime: 0,
                pseudoElement: 0
            }),
            Y0 = Vt(G0),
            V0 = tt({}, Xa, {
                clipboardData: function(t) {
                    return "clipboardData" in t ? t.clipboardData : window.clipboardData
                }
            }),
            j0 = Vt(V0),
            Q0 = tt({}, Xa, {
                data: 0
            }),
            Xc = Vt(Q0),
            X0 = {
                Esc: "Escape",
                Spacebar: " ",
                Left: "ArrowLeft",
                Up: "ArrowUp",
                Right: "ArrowRight",
                Down: "ArrowDown",
                Del: "Delete",
                Win: "OS",
                Menu: "ContextMenu",
                Apps: "ContextMenu",
                Scroll: "ScrollLock",
                MozPrintableKey: "Unidentified"
            },
            Z0 = {
                8: "Backspace",
                9: "Tab",
                12: "Clear",
                13: "Enter",
                16: "Shift",
                17: "Control",
                18: "Alt",
                19: "Pause",
                20: "CapsLock",
                27: "Escape",
                32: " ",
                33: "PageUp",
                34: "PageDown",
                35: "End",
                36: "Home",
                37: "ArrowLeft",
                38: "ArrowUp",
                39: "ArrowRight",
                40: "ArrowDown",
                45: "Insert",
                46: "Delete",
                112: "F1",
                113: "F2",
                114: "F3",
                115: "F4",
                116: "F5",
                117: "F6",
                118: "F7",
                119: "F8",
                120: "F9",
                121: "F10",
                122: "F11",
                123: "F12",
                144: "NumLock",
                145: "ScrollLock",
                224: "Meta"
            },
            K0 = {
                Alt: "altKey",
                Control: "ctrlKey",
                Meta: "metaKey",
                Shift: "shiftKey"
            };

        function J0(t) {
            var e = this.nativeEvent;
            return e.getModifierState ? e.getModifierState(t) : (t = K0[t]) ? !!e[t] : !1
        }

        function io() {
            return J0
        }
        var F0 = tt({}, Vi, {
                key: function(t) {
                    if (t.key) {
                        var e = X0[t.key] || t.key;
                        if (e !== "Unidentified") return e
                    }
                    return t.type === "keypress" ? (t = wl(t), t === 13 ? "Enter" : String.fromCharCode(t)) : t.type === "keydown" || t.type === "keyup" ? Z0[t.keyCode] || "Unidentified" : ""
                },
                code: 0,
                location: 0,
                ctrlKey: 0,
                shiftKey: 0,
                altKey: 0,
                metaKey: 0,
                repeat: 0,
                locale: 0,
                getModifierState: io,
                charCode: function(t) {
                    return t.type === "keypress" ? wl(t) : 0
                },
                keyCode: function(t) {
                    return t.type === "keydown" || t.type === "keyup" ? t.keyCode : 0
                },
                which: function(t) {
                    return t.type === "keypress" ? wl(t) : t.type === "keydown" || t.type === "keyup" ? t.keyCode : 0
                }
            }),
            P0 = Vt(F0),
            $0 = tt({}, yu, {
                pointerId: 0,
                width: 0,
                height: 0,
                pressure: 0,
                tangentialPressure: 0,
                tiltX: 0,
                tiltY: 0,
                twist: 0,
                pointerType: 0,
                isPrimary: 0
            }),
            Zc = Vt($0),
            W0 = tt({}, Vi, {
                touches: 0,
                targetTouches: 0,
                changedTouches: 0,
                altKey: 0,
                metaKey: 0,
                ctrlKey: 0,
                shiftKey: 0,
                getModifierState: io
            }),
            I0 = Vt(W0),
            ty = tt({}, Xa, {
                propertyName: 0,
                elapsedTime: 0,
                pseudoElement: 0
            }),
            ey = Vt(ty),
            ay = tt({}, yu, {
                deltaX: function(t) {
                    return "deltaX" in t ? t.deltaX : "wheelDeltaX" in t ? -t.wheelDeltaX : 0
                },
                deltaY: function(t) {
                    return "deltaY" in t ? t.deltaY : "wheelDeltaY" in t ? -t.wheelDeltaY : "wheelDelta" in t ? -t.wheelDelta : 0
                },
                deltaZ: 0,
                deltaMode: 0
            }),
            ny = Vt(ay),
            iy = tt({}, Xa, {
                newState: 0,
                oldState: 0
            }),
            ly = Vt(iy),
            uy = [9, 13, 27, 32],
            lo = Ye && "CompositionEvent" in window,
            ci = null;
        Ye && "documentMode" in document && (ci = document.documentMode);
        var sy = Ye && "TextEvent" in window && !ci,
            Dd = Ye && (!lo || ci && 8 < ci && 11 >= ci),
            Kc = " ",
            Jc = !1;

        function Rd(t, e) {
            switch (t) {
                case "keyup":
                    return uy.indexOf(e.keyCode) !== -1;
                case "keydown":
                    return e.keyCode !== 229;
                case "keypress":
                case "mousedown":
                case "focusout":
                    return !0;
                default:
                    return !1
            }
        }

        function Od(t) {
            return t = t.detail, typeof t == "object" && "data" in t ? t.data : null
        }
        var fn = !1;

        function ry(t, e) {
            switch (t) {
                case "compositionend":
                    return Od(e);
                case "keypress":
                    return e.which !== 32 ? null : (Jc = !0, Kc);
                case "textInput":
                    return t = e.data, t === Kc && Jc ? null : t;
                default:
                    return null
            }
        }

        function oy(t, e) {
            if (fn) return t === "compositionend" || !lo && Rd(t, e) ? (t = Cd(), xl = no = na = null, fn = !1, t) : null;
            switch (t) {
                case "paste":
                    return null;
                case "keypress":
                    if (!(e.ctrlKey || e.altKey || e.metaKey) || e.ctrlKey && e.altKey) {
                        if (e.char && 1 < e.char.length) return e.char;
                        if (e.which) return String.fromCharCode(e.which)
                    }
                    return null;
                case "compositionend":
                    return Dd && e.locale !== "ko" ? null : e.data;
                default:
                    return null
            }
        }
        var cy = {
            color: !0,
            date: !0,
            datetime: !0,
            "datetime-local": !0,
            email: !0,
            month: !0,
            number: !0,
            password: !0,
            range: !0,
            search: !0,
            tel: !0,
            text: !0,
            time: !0,
            url: !0,
            week: !0
        };

        function Fc(t) {
            var e = t && t.nodeName && t.nodeName.toLowerCase();
            return e === "input" ? !!cy[t.type] : e === "textarea"
        }

        function Ud(t, e, a, n) {
            cn ? Tn ? Tn.push(n) : Tn = [n] : cn = n, e = su(e, "onChange"), 0 < e.length && (a = new pu("onChange", "change", null, a, n), t.push({
                event: a,
                listeners: e
            }))
        }
        var fi = null,
            Ai = null;

        function fy(t) {
            zm(t, 0)
        }

        function vu(t) {
            var e = si(t);
            if (Md(e)) return t
        }

        function Pc(t, e) {
            if (t === "change") return e
        }
        var _d = !1;
        Ye && (Ye ? (hl = "oninput" in document, hl || (Ds = document.createElement("div"), Ds.setAttribute("oninput", "return;"), hl = typeof Ds.oninput == "function"), dl = hl) : dl = !1, _d = dl && (!document.documentMode || 9 < document.documentMode));
        var dl, hl, Ds;

        function $c() {
            fi && (fi.detachEvent("onpropertychange", Bd), Ai = fi = null)
        }

        function Bd(t) {
            if (t.propertyName === "value" && vu(Ai)) {
                var e = [];
                Ud(e, Ai, t, ao(t)), zd(fy, e)
            }
        }

        function dy(t, e, a) {
            t === "focusin" ? ($c(), fi = e, Ai = a, fi.attachEvent("onpropertychange", Bd)) : t === "focusout" && $c()
        }

        function hy(t) {
            if (t === "selectionchange" || t === "keyup" || t === "keydown") return vu(Ai)
        }

        function my(t, e) {
            if (t === "click") return vu(e)
        }

        function py(t, e) {
            if (t === "input" || t === "change") return vu(e)
        }

        function yy(t, e) {
            return t === e && (t !== 0 || 1 / t === 1 / e) || t !== t && e !== e
        }
        var $t = typeof Object.is == "function" ? Object.is : yy;

        function xi(t, e) {
            if ($t(t, e)) return !0;
            if (typeof t != "object" || t === null || typeof e != "object" || e === null) return !1;
            var a = Object.keys(t),
                n = Object.keys(e);
            if (a.length !== n.length) return !1;
            for (n = 0; n < a.length; n++) {
                var i = a[n];
                if (!sr.call(e, i) || !$t(t[i], e[i])) return !1
            }
            return !0
        }

        function Wc(t) {
            for (; t && t.firstChild;) t = t.firstChild;
            return t
        }

        function Ic(t, e) {
            var a = Wc(t);
            t = 0;
            for (var n; a;) {
                if (a.nodeType === 3) {
                    if (n = t + a.textContent.length, t <= e && n >= e) return {
                        node: a,
                        offset: e - t
                    };
                    t = n
                }
                t: {
                    for (; a;) {
                        if (a.nextSibling) {
                            a = a.nextSibling;
                            break t
                        }
                        a = a.parentNode
                    }
                    a = void 0
                }
                a = Wc(a)
            }
        }

        function Nd(t, e) {
            return t && e ? t === e ? !0 : t && t.nodeType === 3 ? !1 : e && e.nodeType === 3 ? Nd(t, e.parentNode) : "contains" in t ? t.contains(e) : t.compareDocumentPosition ? !!(t.compareDocumentPosition(e) & 16) : !1 : !1
        }

        function Hd(t) {
            t = t != null && t.ownerDocument != null && t.ownerDocument.defaultView != null ? t.ownerDocument.defaultView : window;
            for (var e = jl(t.document); e instanceof t.HTMLIFrameElement;) {
                try {
                    var a = typeof e.contentWindow.location.href == "string"
                } catch {
                    a = !1
                }
                if (a) t = e.contentWindow;
                else break;
                e = jl(t.document)
            }
            return e
        }

        function uo(t) {
            var e = t && t.nodeName && t.nodeName.toLowerCase();
            return e && (e === "input" && (t.type === "text" || t.type === "search" || t.type === "tel" || t.type === "url" || t.type === "password") || e === "textarea" || t.contentEditable === "true")
        }
        var vy = Ye && "documentMode" in document && 11 >= document.documentMode,
            dn = null,
            mr = null,
            di = null,
            pr = !1;

        function tf(t, e, a) {
            var n = a.window === a ? a.document : a.nodeType === 9 ? a : a.ownerDocument;
            pr || dn == null || dn !== jl(n) || (n = dn, "selectionStart" in n && uo(n) ? n = {
                start: n.selectionStart,
                end: n.selectionEnd
            } : (n = (n.ownerDocument && n.ownerDocument.defaultView || window).getSelection(), n = {
                anchorNode: n.anchorNode,
                anchorOffset: n.anchorOffset,
                focusNode: n.focusNode,
                focusOffset: n.focusOffset
            }), di && xi(di, n) || (di = n, n = su(mr, "onSelect"), 0 < n.length && (e = new pu("onSelect", "select", null, e, a), t.push({
                event: e,
                listeners: n
            }), e.target = dn)))
        }

        function Ca(t, e) {
            var a = {};
            return a[t.toLowerCase()] = e.toLowerCase(), a["Webkit" + t] = "webkit" + e, a["Moz" + t] = "moz" + e, a
        }
        var hn = {
                animationend: Ca("Animation", "AnimationEnd"),
                animationiteration: Ca("Animation", "AnimationIteration"),
                animationstart: Ca("Animation", "AnimationStart"),
                transitionrun: Ca("Transition", "TransitionRun"),
                transitionstart: Ca("Transition", "TransitionStart"),
                transitioncancel: Ca("Transition", "TransitionCancel"),
                transitionend: Ca("Transition", "TransitionEnd")
            },
            Rs = {},
            qd = {};
        Ye && (qd = document.createElement("div").style, "AnimationEvent" in window || (delete hn.animationend.animation, delete hn.animationiteration.animation, delete hn.animationstart.animation), "TransitionEvent" in window || delete hn.transitionend.transition);

        function Za(t) {
            if (Rs[t]) return Rs[t];
            if (!hn[t]) return t;
            var e = hn[t],
                a;
            for (a in e)
                if (e.hasOwnProperty(a) && a in qd) return Rs[t] = e[a];
            return t
        }
        var Ld = Za("animationend"),
            Gd = Za("animationiteration"),
            Yd = Za("animationstart"),
            gy = Za("transitionrun"),
            by = Za("transitionstart"),
            Sy = Za("transitioncancel"),
            Vd = Za("transitionend"),
            jd = new Map,
            yr = "abort auxClick beforeToggle cancel canPlay canPlayThrough click close contextMenu copy cut drag dragEnd dragEnter dragExit dragLeave dragOver dragStart drop durationChange emptied encrypted ended error gotPointerCapture input invalid keyDown keyPress keyUp load loadedData loadedMetadata loadStart lostPointerCapture mouseDown mouseMove mouseOut mouseOver mouseUp paste pause play playing pointerCancel pointerDown pointerMove pointerOut pointerOver pointerUp progress rateChange reset resize seeked seeking stalled submit suspend timeUpdate touchCancel touchEnd touchStart volumeChange scroll toggle touchMove waiting wheel".split(" ");
        yr.push("scrollEnd");

        function ye(t, e) {
            jd.set(t, e), Qa(e, [t])
        }
        var Ql = typeof reportError == "function" ? reportError : function(t) {
                if (typeof window == "object" && typeof window.ErrorEvent == "function") {
                    var e = new window.ErrorEvent("error", {
                        bubbles: !0,
                        cancelable: !0,
                        message: typeof t == "object" && t !== null && typeof t.message == "string" ? String(t.message) : String(t),
                        error: t
                    });
                    if (!window.dispatchEvent(e)) return
                } else if (typeof process == "object" && typeof process.emit == "function") {
                    process.emit("uncaughtException", t);
                    return
                }
                console.error(t)
            },
            ae = [],
            mn = 0,
            so = 0;

        function gu() {
            for (var t = mn, e = so = mn = 0; e < t;) {
                var a = ae[e];
                ae[e++] = null;
                var n = ae[e];
                ae[e++] = null;
                var i = ae[e];
                ae[e++] = null;
                var l = ae[e];
                if (ae[e++] = null, n !== null && i !== null) {
                    var u = n.pending;
                    u === null ? i.next = i : (i.next = u.next, u.next = i), n.pending = i
                }
                l !== 0 && Qd(a, i, l)
            }
        }

        function bu(t, e, a, n) {
            ae[mn++] = t, ae[mn++] = e, ae[mn++] = a, ae[mn++] = n, so |= n, t.lanes |= n, t = t.alternate, t !== null && (t.lanes |= n)
        }

        function ro(t, e, a, n) {
            return bu(t, e, a, n), Xl(t)
        }

        function Ka(t, e) {
            return bu(t, null, null, e), Xl(t)
        }

        function Qd(t, e, a) {
            t.lanes |= a;
            var n = t.alternate;
            n !== null && (n.lanes |= a);
            for (var i = !1, l = t.return; l !== null;) l.childLanes |= a, n = l.alternate, n !== null && (n.childLanes |= a), l.tag === 22 && (t = l.stateNode, t === null || t._visibility & 1 || (i = !0)), t = l, l = l.return;
            return t.tag === 3 ? (l = t.stateNode, i && e !== null && (i = 31 - Ft(a), t = l.hiddenUpdates, n = t[i], n === null ? t[i] = [e] : n.push(e), e.lane = a | 536870912), l) : null
        }

        function Xl(t) {
            if (50 < Ti) throw Ti = 0, Hr = null, Error(T(185));
            for (var e = t.return; e !== null;) t = e, e = t.return;
            return t.tag === 3 ? t.stateNode : null
        }
        var pn = {};

        function Ty(t, e, a, n) {
            this.tag = t, this.key = a, this.sibling = this.child = this.return = this.stateNode = this.type = this.elementType = null, this.index = 0, this.refCleanup = this.ref = null, this.pendingProps = e, this.dependencies = this.memoizedState = this.updateQueue = this.memoizedProps = null, this.mode = n, this.subtreeFlags = this.flags = 0, this.deletions = null, this.childLanes = this.lanes = 0, this.alternate = null
        }

        function Xt(t, e, a, n) {
            return new Ty(t, e, a, n)
        }

        function oo(t) {
            return t = t.prototype, !(!t || !t.isReactComponent)
        }

        function qe(t, e) {
            var a = t.alternate;
            return a === null ? (a = Xt(t.tag, e, t.key, t.mode), a.elementType = t.elementType, a.type = t.type, a.stateNode = t.stateNode, a.alternate = t, t.alternate = a) : (a.pendingProps = e, a.type = t.type, a.flags = 0, a.subtreeFlags = 0, a.deletions = null), a.flags = t.flags & 65011712, a.childLanes = t.childLanes, a.lanes = t.lanes, a.child = t.child, a.memoizedProps = t.memoizedProps, a.memoizedState = t.memoizedState, a.updateQueue = t.updateQueue, e = t.dependencies, a.dependencies = e === null ? null : {
                lanes: e.lanes,
                firstContext: e.firstContext
            }, a.sibling = t.sibling, a.index = t.index, a.ref = t.ref, a.refCleanup = t.refCleanup, a
        }

        function Xd(t, e) {
            t.flags &= 65011714;
            var a = t.alternate;
            return a === null ? (t.childLanes = 0, t.lanes = e, t.child = null, t.subtreeFlags = 0, t.memoizedProps = null, t.memoizedState = null, t.updateQueue = null, t.dependencies = null, t.stateNode = null) : (t.childLanes = a.childLanes, t.lanes = a.lanes, t.child = a.child, t.subtreeFlags = 0, t.deletions = null, t.memoizedProps = a.memoizedProps, t.memoizedState = a.memoizedState, t.updateQueue = a.updateQueue, t.type = a.type, e = a.dependencies, t.dependencies = e === null ? null : {
                lanes: e.lanes,
                firstContext: e.firstContext
            }), t
        }

        function zl(t, e, a, n, i, l) {
            var u = 0;
            if (n = t, typeof t == "function") oo(t) && (u = 1);
            else if (typeof t == "string") u = kv(t, a, Ee.current) ? 26 : t === "html" || t === "head" || t === "body" ? 27 : 5;
            else t: switch (t) {
                case nr:
                    return t = Xt(31, a, e, i), t.elementType = nr, t.lanes = l, t;
                case sn:
                    return Ba(a.children, i, l, e);
                case cd:
                    u = 8, i |= 24;
                    break;
                case tr:
                    return t = Xt(12, a, e, i | 2), t.elementType = tr, t.lanes = l, t;
                case er:
                    return t = Xt(13, a, e, i), t.elementType = er, t.lanes = l, t;
                case ar:
                    return t = Xt(19, a, e, i), t.elementType = ar, t.lanes = l, t;
                default:
                    if (typeof t == "object" && t !== null) switch (t.$$typeof) {
                        case Be:
                            u = 10;
                            break t;
                        case fd:
                            u = 9;
                            break t;
                        case Fr:
                            u = 11;
                            break t;
                        case Pr:
                            u = 14;
                            break t;
                        case Pe:
                            u = 16, n = null;
                            break t
                    }
                    u = 29, a = Error(T(130, t === null ? "null" : typeof t, "")), n = null
            }
            return e = Xt(u, a, e, i), e.elementType = t, e.type = n, e.lanes = l, e
        }

        function Ba(t, e, a, n) {
            return t = Xt(7, t, n, e), t.lanes = a, t
        }

        function Os(t, e, a) {
            return t = Xt(6, t, null, e), t.lanes = a, t
        }

        function Zd(t) {
            var e = Xt(18, null, null, 0);
            return e.stateNode = t, e
        }

        function Us(t, e, a) {
            return e = Xt(4, t.children !== null ? t.children : [], t.key, e), e.lanes = a, e.stateNode = {
                containerInfo: t.containerInfo,
                pendingChildren: null,
                implementation: t.implementation
            }, e
        }
        var ef = new WeakMap;

        function se(t, e) {
            if (typeof t == "object" && t !== null) {
                var a = ef.get(t);
                return a !== void 0 ? a : (e = {
                    value: t,
                    source: e,
                    stack: Nc(e)
                }, ef.set(t, e), e)
            }
            return {
                value: t,
                source: e,
                stack: Nc(e)
            }
        }
        var yn = [],
            vn = 0,
            Zl = null,
            wi = 0,
            ie = [],
            le = 0,
            ya = null,
            be = 1,
            Se = "";

        function Ue(t, e) {
            yn[vn++] = wi, yn[vn++] = Zl, Zl = t, wi = e
        }

        function Kd(t, e, a) {
            ie[le++] = be, ie[le++] = Se, ie[le++] = ya, ya = t;
            var n = be;
            t = Se;
            var i = 32 - Ft(n) - 1;
            n &= ~(1 << i), a += 1;
            var l = 32 - Ft(e) + i;
            if (30 < l) {
                var u = i - i % 5;
                l = (n & (1 << u) - 1).toString(32), n >>= u, i -= u, be = 1 << 32 - Ft(e) + i | a << i | n, Se = l + t
            } else be = 1 << l | a << i | n, Se = t
        }

        function co(t) {
            t.return !== null && (Ue(t, 1), Kd(t, 1, 0))
        }

        function fo(t) {
            for (; t === Zl;) Zl = yn[--vn], yn[vn] = null, wi = yn[--vn], yn[vn] = null;
            for (; t === ya;) ya = ie[--le], ie[le] = null, Se = ie[--le], ie[le] = null, be = ie[--le], ie[le] = null
        }

        function Jd(t, e) {
            ie[le++] = be, ie[le++] = Se, ie[le++] = ya, be = e.id, Se = e.overflow, ya = t
        }
        var At = null,
            I = null,
            L = !1,
            ra = null,
            re = !1,
            vr = Error(T(519));

        function va(t) {
            var e = Error(T(418, 1 < arguments.length && arguments[1] !== void 0 && arguments[1] ? "text" : "HTML", ""));
            throw zi(se(e, t)), vr
        }

        function af(t) {
            var e = t.stateNode,
                a = t.type,
                n = t.memoizedProps;
            switch (e[kt] = t, e[Yt] = n, a) {
                case "dialog":
                    N("cancel", e), N("close", e);
                    break;
                case "iframe":
                case "object":
                case "embed":
                    N("load", e);
                    break;
                case "video":
                case "audio":
                    for (a = 0; a < Oi.length; a++) N(Oi[a], e);
                    break;
                case "source":
                    N("error", e);
                    break;
                case "img":
                case "image":
                case "link":
                    N("error", e), N("load", e);
                    break;
                case "details":
                    N("toggle", e);
                    break;
                case "input":
                    N("invalid", e), kd(e, n.value, n.defaultValue, n.checked, n.defaultChecked, n.type, n.name, !0);
                    break;
                case "select":
                    N("invalid", e);
                    break;
                case "textarea":
                    N("invalid", e), xd(e, n.value, n.defaultValue, n.children)
            }
            a = n.children, typeof a != "string" && typeof a != "number" && typeof a != "bigint" || e.textContent === "" + a || n.suppressHydrationWarning === !0 || Dm(e.textContent, a) ? (n.popover != null && (N("beforetoggle", e), N("toggle", e)), n.onScroll != null && N("scroll", e), n.onScrollEnd != null && N("scrollend", e), n.onClick != null && (e.onclick = Ne), e = !0) : e = !1, e || va(t, !0)
        }

        function nf(t) {
            for (At = t.return; At;) switch (At.tag) {
                case 5:
                case 31:
                case 13:
                    re = !1;
                    return;
                case 27:
                case 3:
                    re = !0;
                    return;
                default:
                    At = At.return
            }
        }

        function an(t) {
            if (t !== At) return !1;
            if (!L) return nf(t), L = !0, !1;
            var e = t.tag,
                a;
            if ((a = e !== 3 && e !== 27) && ((a = e === 5) && (a = t.type, a = !(a !== "form" && a !== "button") || Vr(t.type, t.memoizedProps)), a = !a), a && I && va(t), nf(t), e === 13) {
                if (t = t.memoizedState, t = t !== null ? t.dehydrated : null, !t) throw Error(T(317));
                I = Zf(t)
            } else if (e === 31) {
                if (t = t.memoizedState, t = t !== null ? t.dehydrated : null, !t) throw Error(T(317));
                I = Zf(t)
            } else e === 27 ? (e = I, Ta(t.type) ? (t = Zr, Zr = null, I = t) : I = e) : I = At ? ce(t.stateNode.nextSibling) : null;
            return !0
        }

        function La() {
            I = At = null, L = !1
        }

        function _s() {
            var t = ra;
            return t !== null && (Lt === null ? Lt = t : Lt.push.apply(Lt, t), ra = null), t
        }

        function zi(t) {
            ra === null ? ra = [t] : ra.push(t)
        }
        var gr = Me(null),
            Ja = null,
            He = null;

        function We(t, e, a) {
            P(gr, e._currentValue), e._currentValue = a
        }

        function Le(t) {
            t._currentValue = gr.current, St(gr)
        }

        function br(t, e, a) {
            for (; t !== null;) {
                var n = t.alternate;
                if ((t.childLanes & e) !== e ? (t.childLanes |= e, n !== null && (n.childLanes |= e)) : n !== null && (n.childLanes & e) !== e && (n.childLanes |= e), t === a) break;
                t = t.return
            }
        }

        function Sr(t, e, a, n) {
            var i = t.child;
            for (i !== null && (i.return = t); i !== null;) {
                var l = i.dependencies;
                if (l !== null) {
                    var u = i.child;
                    l = l.firstContext;
                    t: for (; l !== null;) {
                        var s = l;
                        l = i;
                        for (var r = 0; r < e.length; r++)
                            if (s.context === e[r]) {
                                l.lanes |= a, s = l.alternate, s !== null && (s.lanes |= a), br(l.return, a, t), n || (u = null);
                                break t
                            } l = s.next
                    }
                } else if (i.tag === 18) {
                    if (u = i.return, u === null) throw Error(T(341));
                    u.lanes |= a, l = u.alternate, l !== null && (l.lanes |= a), br(u, a, t), u = null
                } else u = i.child;
                if (u !== null) u.return = i;
                else
                    for (u = i; u !== null;) {
                        if (u === t) {
                            u = null;
                            break
                        }
                        if (i = u.sibling, i !== null) {
                            i.return = u.return, u = i;
                            break
                        }
                        u = u.return
                    }
                i = u
            }
        }

        function Ln(t, e, a, n) {
            t = null;
            for (var i = e, l = !1; i !== null;) {
                if (!l) {
                    if ((i.flags & 524288) !== 0) l = !0;
                    else if ((i.flags & 262144) !== 0) break
                }
                if (i.tag === 10) {
                    var u = i.alternate;
                    if (u === null) throw Error(T(387));
                    if (u = u.memoizedProps, u !== null) {
                        var s = i.type;
                        $t(i.pendingProps.value, u.value) || (t !== null ? t.push(s) : t = [s])
                    }
                } else if (i === Ll.current) {
                    if (u = i.alternate, u === null) throw Error(T(387));
                    u.memoizedState.memoizedState !== i.memoizedState.memoizedState && (t !== null ? t.push(_i) : t = [_i])
                }
                i = i.return
            }
            t !== null && Sr(e, t, a, n), e.flags |= 262144
        }

        function Kl(t) {
            for (t = t.firstContext; t !== null;) {
                if (!$t(t.context._currentValue, t.memoizedValue)) return !0;
                t = t.next
            }
            return !1
        }

        function Ga(t) {
            Ja = t, He = null, t = t.dependencies, t !== null && (t.firstContext = null)
        }

        function xt(t) {
            return Fd(Ja, t)
        }

        function ml(t, e) {
            return Ja === null && Ga(t), Fd(t, e)
        }

        function Fd(t, e) {
            var a = e._currentValue;
            if (e = {
                    context: e,
                    memoizedValue: a,
                    next: null
                }, He === null) {
                if (t === null) throw Error(T(308));
                He = e, t.dependencies = {
                    lanes: 0,
                    firstContext: e
                }, t.flags |= 524288
            } else He = He.next = e;
            return a
        }
        var Ey = typeof AbortController < "u" ? AbortController : function() {
                var t = [],
                    e = this.signal = {
                        aborted: !1,
                        addEventListener: function(a, n) {
                            t.push(n)
                        }
                    };
                this.abort = function() {
                    e.aborted = !0, t.forEach(function(a) {
                        return a()
                    })
                }
            },
            My = vt.unstable_scheduleCallback,
            ky = vt.unstable_NormalPriority,
            mt = {
                $$typeof: Be,
                Consumer: null,
                Provider: null,
                _currentValue: null,
                _currentValue2: null,
                _threadCount: 0
            };

        function ho() {
            return {
                controller: new Ey,
                data: new Map,
                refCount: 0
            }
        }

        function ji(t) {
            t.refCount--, t.refCount === 0 && My(ky, function() {
                t.controller.abort()
            })
        }
        var hi = null,
            Tr = 0,
            Cn = 0,
            En = null;

        function Ay(t, e) {
            if (hi === null) {
                var a = hi = [];
                Tr = 0, Cn = qo(), En = {
                    status: "pending",
                    value: void 0,
                    then: function(n) {
                        a.push(n)
                    }
                }
            }
            return Tr++, e.then(lf, lf), e
        }

        function lf() {
            if (--Tr === 0 && hi !== null) {
                En !== null && (En.status = "fulfilled");
                var t = hi;
                hi = null, Cn = 0, En = null;
                for (var e = 0; e < t.length; e++)(0, t[e])()
            }
        }

        function xy(t, e) {
            var a = [],
                n = {
                    status: "pending",
                    value: null,
                    reason: null,
                    then: function(i) {
                        a.push(i)
                    }
                };
            return t.then(function() {
                n.status = "fulfilled", n.value = e;
                for (var i = 0; i < a.length; i++)(0, a[i])(e)
            }, function(i) {
                for (n.status = "rejected", n.reason = i, i = 0; i < a.length; i++)(0, a[i])(void 0)
            }), n
        }
        var uf = D.S;
        D.S = function(t, e) {
            om = Kt(), typeof e == "object" && e !== null && typeof e.then == "function" && Ay(t, e), uf !== null && uf(t, e)
        };
        var Na = Me(null);

        function mo() {
            var t = Na.current;
            return t !== null ? t : J.pooledCache
        }

        function Cl(t, e) {
            e === null ? P(Na, Na.current) : P(Na, e.pool)
        }

        function Pd() {
            var t = mo();
            return t === null ? null : {
                parent: mt._currentValue,
                pool: t
            }
        }
        var Gn = Error(T(460)),
            po = Error(T(474)),
            Su = Error(T(542)),
            Jl = {
                then: function() {}
            };

        function sf(t) {
            return t = t.status, t === "fulfilled" || t === "rejected"
        }

        function $d(t, e, a) {
            switch (a = t[a], a === void 0 ? t.push(e) : a !== e && (e.then(Ne, Ne), e = a), e.status) {
                case "fulfilled":
                    return e.value;
                case "rejected":
                    throw t = e.reason, of(t), t;
                default:
                    if (typeof e.status == "string") e.then(Ne, Ne);
                    else {
                        if (t = J, t !== null && 100 < t.shellSuspendCounter) throw Error(T(482));
                        t = e, t.status = "pending", t.then(function(n) {
                            if (e.status === "pending") {
                                var i = e;
                                i.status = "fulfilled", i.value = n
                            }
                        }, function(n) {
                            if (e.status === "pending") {
                                var i = e;
                                i.status = "rejected", i.reason = n
                            }
                        })
                    }
                    switch (e.status) {
                        case "fulfilled":
                            return e.value;
                        case "rejected":
                            throw t = e.reason, of(t), t
                    }
                    throw Ha = e, Gn
            }
        }

        function Oa(t) {
            try {
                var e = t._init;
                return e(t._payload)
            } catch (a) {
                throw a !== null && typeof a == "object" && typeof a.then == "function" ? (Ha = a, Gn) : a
            }
        }
        var Ha = null;

        function rf() {
            if (Ha === null) throw Error(T(459));
            var t = Ha;
            return Ha = null, t
        }

        function of(t) {
            if (t === Gn || t === Su) throw Error(T(483))
        }
        var Mn = null,
            Ci = 0;

        function pl(t) {
            var e = Ci;
            return Ci += 1, Mn === null && (Mn = []), $d(Mn, t, e)
        }

        function ti(t, e) {
            e = e.props.ref, t.ref = e !== void 0 ? e : null
        }

        function yl(t, e) {
            throw e.$$typeof === d0 ? Error(T(525)) : (t = Object.prototype.toString.call(e), Error(T(31, t === "[object Object]" ? "object with keys {" + Object.keys(e).join(", ") + "}" : t)))
        }

        function Wd(t) {
            function e(y, m) {
                if (t) {
                    var v = y.deletions;
                    v === null ? (y.deletions = [m], y.flags |= 16) : v.push(m)
                }
            }

            function a(y, m) {
                if (!t) return null;
                for (; m !== null;) e(y, m), m = m.sibling;
                return null
            }

            function n(y) {
                for (var m = new Map; y !== null;) y.key !== null ? m.set(y.key, y) : m.set(y.index, y), y = y.sibling;
                return m
            }

            function i(y, m) {
                return y = qe(y, m), y.index = 0, y.sibling = null, y
            }

            function l(y, m, v) {
                return y.index = v, t ? (v = y.alternate, v !== null ? (v = v.index, v < m ? (y.flags |= 67108866, m) : v) : (y.flags |= 67108866, m)) : (y.flags |= 1048576, m)
            }

            function u(y) {
                return t && y.alternate === null && (y.flags |= 67108866), y
            }

            function s(y, m, v, S) {
                return m === null || m.tag !== 6 ? (m = Os(v, y.mode, S), m.return = y, m) : (m = i(m, v), m.return = y, m)
            }

            function r(y, m, v, S) {
                var A = v.type;
                return A === sn ? d(y, m, v.props.children, S, v.key) : m !== null && (m.elementType === A || typeof A == "object" && A !== null && A.$$typeof === Pe && Oa(A) === m.type) ? (m = i(m, v.props), ti(m, v), m.return = y, m) : (m = zl(v.type, v.key, v.props, null, y.mode, S), ti(m, v), m.return = y, m)
            }

            function o(y, m, v, S) {
                return m === null || m.tag !== 4 || m.stateNode.containerInfo !== v.containerInfo || m.stateNode.implementation !== v.implementation ? (m = Us(v, y.mode, S), m.return = y, m) : (m = i(m, v.children || []), m.return = y, m)
            }

            function d(y, m, v, S, A) {
                return m === null || m.tag !== 7 ? (m = Ba(v, y.mode, S, A), m.return = y, m) : (m = i(m, v), m.return = y, m)
            }

            function h(y, m, v) {
                if (typeof m == "string" && m !== "" || typeof m == "number" || typeof m == "bigint") return m = Os("" + m, y.mode, v), m.return = y, m;
                if (typeof m == "object" && m !== null) {
                    switch (m.$$typeof) {
                        case ul:
                            return v = zl(m.type, m.key, m.props, null, y.mode, v), ti(v, m), v.return = y, v;
                        case li:
                            return m = Us(m, y.mode, v), m.return = y, m;
                        case Pe:
                            return m = Oa(m), h(y, m, v)
                    }
                    if (ui(m) || Wn(m)) return m = Ba(m, y.mode, v, null), m.return = y, m;
                    if (typeof m.then == "function") return h(y, pl(m), v);
                    if (m.$$typeof === Be) return h(y, ml(y, m), v);
                    yl(y, m)
                }
                return null
            }

            function c(y, m, v, S) {
                var A = m !== null ? m.key : null;
                if (typeof v == "string" && v !== "" || typeof v == "number" || typeof v == "bigint") return A !== null ? null : s(y, m, "" + v, S);
                if (typeof v == "object" && v !== null) {
                    switch (v.$$typeof) {
                        case ul:
                            return v.key === A ? r(y, m, v, S) : null;
                        case li:
                            return v.key === A ? o(y, m, v, S) : null;
                        case Pe:
                            return v = Oa(v), c(y, m, v, S)
                    }
                    if (ui(v) || Wn(v)) return A !== null ? null : d(y, m, v, S, null);
                    if (typeof v.then == "function") return c(y, m, pl(v), S);
                    if (v.$$typeof === Be) return c(y, m, ml(y, v), S);
                    yl(y, v)
                }
                return null
            }

            function p(y, m, v, S, A) {
                if (typeof S == "string" && S !== "" || typeof S == "number" || typeof S == "bigint") return y = y.get(v) || null, s(m, y, "" + S, A);
                if (typeof S == "object" && S !== null) {
                    switch (S.$$typeof) {
                        case ul:
                            return y = y.get(S.key === null ? v : S.key) || null, r(m, y, S, A);
                        case li:
                            return y = y.get(S.key === null ? v : S.key) || null, o(m, y, S, A);
                        case Pe:
                            return S = Oa(S), p(y, m, v, S, A)
                    }
                    if (ui(S) || Wn(S)) return y = y.get(v) || null, d(m, y, S, A, null);
                    if (typeof S.then == "function") return p(y, m, v, pl(S), A);
                    if (S.$$typeof === Be) return p(y, m, v, ml(m, S), A);
                    yl(m, S)
                }
                return null
            }

            function b(y, m, v, S) {
                for (var A = null, x = null, M = m, R = m = 0, z = null; M !== null && R < v.length; R++) {
                    M.index > R ? (z = M, M = null) : z = M.sibling;
                    var O = c(y, M, v[R], S);
                    if (O === null) {
                        M === null && (M = z);
                        break
                    }
                    t && M && O.alternate === null && e(y, M), m = l(O, m, R), x === null ? A = O : x.sibling = O, x = O, M = z
                }
                if (R === v.length) return a(y, M), L && Ue(y, R), A;
                if (M === null) {
                    for (; R < v.length; R++) M = h(y, v[R], S), M !== null && (m = l(M, m, R), x === null ? A = M : x.sibling = M, x = M);
                    return L && Ue(y, R), A
                }
                for (M = n(M); R < v.length; R++) z = p(M, y, R, v[R], S), z !== null && (t && z.alternate !== null && M.delete(z.key === null ? R : z.key), m = l(z, m, R), x === null ? A = z : x.sibling = z, x = z);
                return t && M.forEach(function(F) {
                    return e(y, F)
                }), L && Ue(y, R), A
            }

            function g(y, m, v, S) {
                if (v == null) throw Error(T(151));
                for (var A = null, x = null, M = m, R = m = 0, z = null, O = v.next(); M !== null && !O.done; R++, O = v.next()) {
                    M.index > R ? (z = M, M = null) : z = M.sibling;
                    var F = c(y, M, O.value, S);
                    if (F === null) {
                        M === null && (M = z);
                        break
                    }
                    t && M && F.alternate === null && e(y, M), m = l(F, m, R), x === null ? A = F : x.sibling = F, x = F, M = z
                }
                if (O.done) return a(y, M), L && Ue(y, R), A;
                if (M === null) {
                    for (; !O.done; R++, O = v.next()) O = h(y, O.value, S), O !== null && (m = l(O, m, R), x === null ? A = O : x.sibling = O, x = O);
                    return L && Ue(y, R), A
                }
                for (M = n(M); !O.done; R++, O = v.next()) O = p(M, y, R, O.value, S), O !== null && (t && O.alternate !== null && M.delete(O.key === null ? R : O.key), m = l(O, m, R), x === null ? A = O : x.sibling = O, x = O);
                return t && M.forEach(function(Dt) {
                    return e(y, Dt)
                }), L && Ue(y, R), A
            }

            function E(y, m, v, S) {
                if (typeof v == "object" && v !== null && v.type === sn && v.key === null && (v = v.props.children), typeof v == "object" && v !== null) {
                    switch (v.$$typeof) {
                        case ul:
                            t: {
                                for (var A = v.key; m !== null;) {
                                    if (m.key === A) {
                                        if (A = v.type, A === sn) {
                                            if (m.tag === 7) {
                                                a(y, m.sibling), S = i(m, v.props.children), S.return = y, y = S;
                                                break t
                                            }
                                        } else if (m.elementType === A || typeof A == "object" && A !== null && A.$$typeof === Pe && Oa(A) === m.type) {
                                            a(y, m.sibling), S = i(m, v.props), ti(S, v), S.return = y, y = S;
                                            break t
                                        }
                                        a(y, m);
                                        break
                                    } else e(y, m);
                                    m = m.sibling
                                }
                                v.type === sn ? (S = Ba(v.props.children, y.mode, S, v.key), S.return = y, y = S) : (S = zl(v.type, v.key, v.props, null, y.mode, S), ti(S, v), S.return = y, y = S)
                            }
                            return u(y);
                        case li:
                            t: {
                                for (A = v.key; m !== null;) {
                                    if (m.key === A)
                                        if (m.tag === 4 && m.stateNode.containerInfo === v.containerInfo && m.stateNode.implementation === v.implementation) {
                                            a(y, m.sibling), S = i(m, v.children || []), S.return = y, y = S;
                                            break t
                                        } else {
                                            a(y, m);
                                            break
                                        }
                                    else e(y, m);
                                    m = m.sibling
                                }
                                S = Us(v, y.mode, S),
                                S.return = y,
                                y = S
                            }
                            return u(y);
                        case Pe:
                            return v = Oa(v), E(y, m, v, S)
                    }
                    if (ui(v)) return b(y, m, v, S);
                    if (Wn(v)) {
                        if (A = Wn(v), typeof A != "function") throw Error(T(150));
                        return v = A.call(v), g(y, m, v, S)
                    }
                    if (typeof v.then == "function") return E(y, m, pl(v), S);
                    if (v.$$typeof === Be) return E(y, m, ml(y, v), S);
                    yl(y, v)
                }
                return typeof v == "string" && v !== "" || typeof v == "number" || typeof v == "bigint" ? (v = "" + v, m !== null && m.tag === 6 ? (a(y, m.sibling), S = i(m, v), S.return = y, y = S) : (a(y, m), S = Os(v, y.mode, S), S.return = y, y = S), u(y)) : a(y, m)
            }
            return function(y, m, v, S) {
                try {
                    Ci = 0;
                    var A = E(y, m, v, S);
                    return Mn = null, A
                } catch (M) {
                    if (M === Gn || M === Su) throw M;
                    var x = Xt(29, M, null, y.mode);
                    return x.lanes = S, x.return = y, x
                }
            }
        }
        var Ya = Wd(!0),
            Id = Wd(!1),
            $e = !1;

        function yo(t) {
            t.updateQueue = {
                baseState: t.memoizedState,
                firstBaseUpdate: null,
                lastBaseUpdate: null,
                shared: {
                    pending: null,
                    lanes: 0,
                    hiddenCallbacks: null
                },
                callbacks: null
            }
        }

        function Er(t, e) {
            t = t.updateQueue, e.updateQueue === t && (e.updateQueue = {
                baseState: t.baseState,
                firstBaseUpdate: t.firstBaseUpdate,
                lastBaseUpdate: t.lastBaseUpdate,
                shared: t.shared,
                callbacks: null
            })
        }

        function oa(t) {
            return {
                lane: t,
                tag: 0,
                payload: null,
                callback: null,
                next: null
            }
        }

        function ca(t, e, a) {
            var n = t.updateQueue;
            if (n === null) return null;
            if (n = n.shared, (G & 2) !== 0) {
                var i = n.pending;
                return i === null ? e.next = e : (e.next = i.next, i.next = e), n.pending = e, e = Xl(t), Qd(t, null, a), e
            }
            return bu(t, n, e, a), Xl(t)
        }

        function mi(t, e, a) {
            if (e = e.updateQueue, e !== null && (e = e.shared, (a & 4194048) !== 0)) {
                var n = e.lanes;
                n &= t.pendingLanes, a |= n, e.lanes = a, vd(t, a)
            }
        }

        function Bs(t, e) {
            var a = t.updateQueue,
                n = t.alternate;
            if (n !== null && (n = n.updateQueue, a === n)) {
                var i = null,
                    l = null;
                if (a = a.firstBaseUpdate, a !== null) {
                    do {
                        var u = {
                            lane: a.lane,
                            tag: a.tag,
                            payload: a.payload,
                            callback: null,
                            next: null
                        };
                        l === null ? i = l = u : l = l.next = u, a = a.next
                    } while (a !== null);
                    l === null ? i = l = e : l = l.next = e
                } else i = l = e;
                a = {
                    baseState: n.baseState,
                    firstBaseUpdate: i,
                    lastBaseUpdate: l,
                    shared: n.shared,
                    callbacks: n.callbacks
                }, t.updateQueue = a;
                return
            }
            t = a.lastBaseUpdate, t === null ? a.firstBaseUpdate = e : t.next = e, a.lastBaseUpdate = e
        }
        var Mr = !1;

        function pi() {
            if (Mr) {
                var t = En;
                if (t !== null) throw t
            }
        }

        function yi(t, e, a, n) {
            Mr = !1;
            var i = t.updateQueue;
            $e = !1;
            var l = i.firstBaseUpdate,
                u = i.lastBaseUpdate,
                s = i.shared.pending;
            if (s !== null) {
                i.shared.pending = null;
                var r = s,
                    o = r.next;
                r.next = null, u === null ? l = o : u.next = o, u = r;
                var d = t.alternate;
                d !== null && (d = d.updateQueue, s = d.lastBaseUpdate, s !== u && (s === null ? d.firstBaseUpdate = o : s.next = o, d.lastBaseUpdate = r))
            }
            if (l !== null) {
                var h = i.baseState;
                u = 0, d = o = r = null, s = l;
                do {
                    var c = s.lane & -536870913,
                        p = c !== s.lane;
                    if (p ? (q & c) === c : (n & c) === c) {
                        c !== 0 && c === Cn && (Mr = !0), d !== null && (d = d.next = {
                            lane: 0,
                            tag: s.tag,
                            payload: s.payload,
                            callback: null,
                            next: null
                        });
                        t: {
                            var b = t,
                                g = s;c = e;
                            var E = a;
                            switch (g.tag) {
                                case 1:
                                    if (b = g.payload, typeof b == "function") {
                                        h = b.call(E, h, c);
                                        break t
                                    }
                                    h = b;
                                    break t;
                                case 3:
                                    b.flags = b.flags & -65537 | 128;
                                case 0:
                                    if (b = g.payload, c = typeof b == "function" ? b.call(E, h, c) : b, c == null) break t;
                                    h = tt({}, h, c);
                                    break t;
                                case 2:
                                    $e = !0
                            }
                        }
                        c = s.callback, c !== null && (t.flags |= 64, p && (t.flags |= 8192), p = i.callbacks, p === null ? i.callbacks = [c] : p.push(c))
                    } else p = {
                        lane: c,
                        tag: s.tag,
                        payload: s.payload,
                        callback: s.callback,
                        next: null
                    }, d === null ? (o = d = p, r = h) : d = d.next = p, u |= c;
                    if (s = s.next, s === null) {
                        if (s = i.shared.pending, s === null) break;
                        p = s, s = p.next, p.next = null, i.lastBaseUpdate = p, i.shared.pending = null
                    }
                } while (!0);
                d === null && (r = h), i.baseState = r, i.firstBaseUpdate = o, i.lastBaseUpdate = d, l === null && (i.shared.lanes = 0), ba |= u, t.lanes = u, t.memoizedState = h
            }
        }

        function th(t, e) {
            if (typeof t != "function") throw Error(T(191, t));
            t.call(e)
        }

        function eh(t, e) {
            var a = t.callbacks;
            if (a !== null)
                for (t.callbacks = null, t = 0; t < a.length; t++) th(a[t], e)
        }
        var Dn = Me(null),
            Fl = Me(0);

        function cf(t, e) {
            t = Xe, P(Fl, t), P(Dn, e), Xe = t | e.baseLanes
        }

        function kr() {
            P(Fl, Xe), P(Dn, Dn.current)
        }

        function vo() {
            Xe = Fl.current, St(Dn), St(Fl)
        }
        var Wt = Me(null),
            oe = null;

        function Ie(t) {
            var e = t.alternate;
            P(ot, ot.current & 1), P(Wt, t), oe === null && (e === null || Dn.current !== null || e.memoizedState !== null) && (oe = t)
        }

        function Ar(t) {
            P(ot, ot.current), P(Wt, t), oe === null && (oe = t)
        }

        function ah(t) {
            t.tag === 22 ? (P(ot, ot.current), P(Wt, t), oe === null && (oe = t)) : ta(t)
        }

        function ta() {
            P(ot, ot.current), P(Wt, Wt.current)
        }

        function Qt(t) {
            St(Wt), oe === t && (oe = null), St(ot)
        }
        var ot = Me(0);

        function Pl(t) {
            for (var e = t; e !== null;) {
                if (e.tag === 13) {
                    var a = e.memoizedState;
                    if (a !== null && (a = a.dehydrated, a === null || Qr(a) || Xr(a))) return e
                } else if (e.tag === 19 && (e.memoizedProps.revealOrder === "forwards" || e.memoizedProps.revealOrder === "backwards" || e.memoizedProps.revealOrder === "unstable_legacy-backwards" || e.memoizedProps.revealOrder === "together")) {
                    if ((e.flags & 128) !== 0) return e
                } else if (e.child !== null) {
                    e.child.return = e, e = e.child;
                    continue
                }
                if (e === t) break;
                for (; e.sibling === null;) {
                    if (e.return === null || e.return === t) return null;
                    e = e.return
                }
                e.sibling.return = e.return, e = e.sibling
            }
            return null
        }
        var Ve = 0,
            _ = null,
            X = null,
            dt = null,
            $l = !1,
            kn = !1,
            Va = !1,
            Wl = 0,
            Di = 0,
            An = null,
            wy = 0;

        function ut() {
            throw Error(T(321))
        }

        function go(t, e) {
            if (e === null) return !1;
            for (var a = 0; a < e.length && a < t.length; a++)
                if (!$t(t[a], e[a])) return !1;
            return !0
        }

        function bo(t, e, a, n, i, l) {
            return Ve = l, _ = e, e.memoizedState = null, e.updateQueue = null, e.lanes = 0, D.H = t === null || t.memoizedState === null ? Uh : Do, Va = !1, l = a(n, i), Va = !1, kn && (l = ih(e, a, n, i)), nh(t), l
        }

        function nh(t) {
            D.H = Ri;
            var e = X !== null && X.next !== null;
            if (Ve = 0, dt = X = _ = null, $l = !1, Di = 0, An = null, e) throw Error(T(300));
            t === null || pt || (t = t.dependencies, t !== null && Kl(t) && (pt = !0))
        }

        function ih(t, e, a, n) {
            _ = t;
            var i = 0;
            do {
                if (kn && (An = null), Di = 0, kn = !1, 25 <= i) throw Error(T(301));
                if (i += 1, dt = X = null, t.updateQueue != null) {
                    var l = t.updateQueue;
                    l.lastEffect = null, l.events = null, l.stores = null, l.memoCache != null && (l.memoCache.index = 0)
                }
                D.H = _h, l = e(a, n)
            } while (kn);
            return l
        }

        function zy() {
            var t = D.H,
                e = t.useState()[0];
            return e = typeof e.then == "function" ? Qi(e) : e, t = t.useState()[0], (X !== null ? X.memoizedState : null) !== t && (_.flags |= 1024), e
        }

        function So() {
            var t = Wl !== 0;
            return Wl = 0, t
        }

        function To(t, e, a) {
            e.updateQueue = t.updateQueue, e.flags &= -2053, t.lanes &= ~a
        }

        function Eo(t) {
            if ($l) {
                for (t = t.memoizedState; t !== null;) {
                    var e = t.queue;
                    e !== null && (e.pending = null), t = t.next
                }
                $l = !1
            }
            Ve = 0, dt = X = _ = null, kn = !1, Di = Wl = 0, An = null
        }

        function _t() {
            var t = {
                memoizedState: null,
                baseState: null,
                baseQueue: null,
                queue: null,
                next: null
            };
            return dt === null ? _.memoizedState = dt = t : dt = dt.next = t, dt
        }

        function ct() {
            if (X === null) {
                var t = _.alternate;
                t = t !== null ? t.memoizedState : null
            } else t = X.next;
            var e = dt === null ? _.memoizedState : dt.next;
            if (e !== null) dt = e, X = t;
            else {
                if (t === null) throw _.alternate === null ? Error(T(467)) : Error(T(310));
                X = t, t = {
                    memoizedState: X.memoizedState,
                    baseState: X.baseState,
                    baseQueue: X.baseQueue,
                    queue: X.queue,
                    next: null
                }, dt === null ? _.memoizedState = dt = t : dt = dt.next = t
            }
            return dt
        }

        function Tu() {
            return {
                lastEffect: null,
                events: null,
                stores: null,
                memoCache: null
            }
        }

        function Qi(t) {
            var e = Di;
            return Di += 1, An === null && (An = []), t = $d(An, t, e), e = _, (dt === null ? e.memoizedState : dt.next) === null && (e = e.alternate, D.H = e === null || e.memoizedState === null ? Uh : Do), t
        }

        function Eu(t) {
            if (t !== null && typeof t == "object") {
                if (typeof t.then == "function") return Qi(t);
                if (t.$$typeof === Be) return xt(t)
            }
            throw Error(T(438, String(t)))
        }

        function Mo(t) {
            var e = null,
                a = _.updateQueue;
            if (a !== null && (e = a.memoCache), e == null) {
                var n = _.alternate;
                n !== null && (n = n.updateQueue, n !== null && (n = n.memoCache, n != null && (e = {
                    data: n.data.map(function(i) {
                        return i.slice()
                    }),
                    index: 0
                })))
            }
            if (e == null && (e = {
                    data: [],
                    index: 0
                }), a === null && (a = Tu(), _.updateQueue = a), a.memoCache = e, a = e.data[e.index], a === void 0)
                for (a = e.data[e.index] = Array(t), n = 0; n < t; n++) a[n] = h0;
            return e.index++, a
        }

        function je(t, e) {
            return typeof e == "function" ? e(t) : e
        }

        function Dl(t) {
            var e = ct();
            return ko(e, X, t)
        }

        function ko(t, e, a) {
            var n = t.queue;
            if (n === null) throw Error(T(311));
            n.lastRenderedReducer = a;
            var i = t.baseQueue,
                l = n.pending;
            if (l !== null) {
                if (i !== null) {
                    var u = i.next;
                    i.next = l.next, l.next = u
                }
                e.baseQueue = i = l, n.pending = null
            }
            if (l = t.baseState, i === null) t.memoizedState = l;
            else {
                e = i.next;
                var s = u = null,
                    r = null,
                    o = e,
                    d = !1;
                do {
                    var h = o.lane & -536870913;
                    if (h !== o.lane ? (q & h) === h : (Ve & h) === h) {
                        var c = o.revertLane;
                        if (c === 0) r !== null && (r = r.next = {
                            lane: 0,
                            revertLane: 0,
                            gesture: null,
                            action: o.action,
                            hasEagerState: o.hasEagerState,
                            eagerState: o.eagerState,
                            next: null
                        }), h === Cn && (d = !0);
                        else if ((Ve & c) === c) {
                            o = o.next, c === Cn && (d = !0);
                            continue
                        } else h = {
                            lane: 0,
                            revertLane: o.revertLane,
                            gesture: null,
                            action: o.action,
                            hasEagerState: o.hasEagerState,
                            eagerState: o.eagerState,
                            next: null
                        }, r === null ? (s = r = h, u = l) : r = r.next = h, _.lanes |= c, ba |= c;
                        h = o.action, Va && a(l, h), l = o.hasEagerState ? o.eagerState : a(l, h)
                    } else c = {
                        lane: h,
                        revertLane: o.revertLane,
                        gesture: o.gesture,
                        action: o.action,
                        hasEagerState: o.hasEagerState,
                        eagerState: o.eagerState,
                        next: null
                    }, r === null ? (s = r = c, u = l) : r = r.next = c, _.lanes |= h, ba |= h;
                    o = o.next
                } while (o !== null && o !== e);
                if (r === null ? u = l : r.next = s, !$t(l, t.memoizedState) && (pt = !0, d && (a = En, a !== null))) throw a;
                t.memoizedState = l, t.baseState = u, t.baseQueue = r, n.lastRenderedState = l
            }
            return i === null && (n.lanes = 0), [t.memoizedState, n.dispatch]
        }

        function Ns(t) {
            var e = ct(),
                a = e.queue;
            if (a === null) throw Error(T(311));
            a.lastRenderedReducer = t;
            var n = a.dispatch,
                i = a.pending,
                l = e.memoizedState;
            if (i !== null) {
                a.pending = null;
                var u = i = i.next;
                do l = t(l, u.action), u = u.next; while (u !== i);
                $t(l, e.memoizedState) || (pt = !0), e.memoizedState = l, e.baseQueue === null && (e.baseState = l), a.lastRenderedState = l
            }
            return [l, n]
        }

        function lh(t, e, a) {
            var n = _,
                i = ct(),
                l = L;
            if (l) {
                if (a === void 0) throw Error(T(407));
                a = a()
            } else a = e();
            var u = !$t((X || i).memoizedState, a);
            if (u && (i.memoizedState = a, pt = !0), i = i.queue, Ao(rh.bind(null, n, i, t), [t]), i.getSnapshot !== e || u || dt !== null && dt.memoizedState.tag & 1) {
                if (n.flags |= 2048, Rn(9, {
                        destroy: void 0
                    }, sh.bind(null, n, i, a, e), null), J === null) throw Error(T(349));
                l || (Ve & 127) !== 0 || uh(n, e, a)
            }
            return a
        }

        function uh(t, e, a) {
            t.flags |= 16384, t = {
                getSnapshot: e,
                value: a
            }, e = _.updateQueue, e === null ? (e = Tu(), _.updateQueue = e, e.stores = [t]) : (a = e.stores, a === null ? e.stores = [t] : a.push(t))
        }

        function sh(t, e, a, n) {
            e.value = a, e.getSnapshot = n, oh(e) && ch(t)
        }

        function rh(t, e, a) {
            return a(function() {
                oh(e) && ch(t)
            })
        }

        function oh(t) {
            var e = t.getSnapshot;
            t = t.value;
            try {
                var a = e();
                return !$t(t, a)
            } catch {
                return !0
            }
        }

        function ch(t) {
            var e = Ka(t, 2);
            e !== null && Gt(e, t, 2)
        }

        function xr(t) {
            var e = _t();
            if (typeof t == "function") {
                var a = t;
                if (t = a(), Va) {
                    aa(!0);
                    try {
                        a()
                    } finally {
                        aa(!1)
                    }
                }
            }
            return e.memoizedState = e.baseState = t, e.queue = {
                pending: null,
                lanes: 0,
                dispatch: null,
                lastRenderedReducer: je,
                lastRenderedState: t
            }, e
        }

        function fh(t, e, a, n) {
            return t.baseState = a, ko(t, X, typeof n == "function" ? n : je)
        }

        function Cy(t, e, a, n, i) {
            if (ku(t)) throw Error(T(485));
            if (t = e.action, t !== null) {
                var l = {
                    payload: i,
                    action: t,
                    next: null,
                    isTransition: !0,
                    status: "pending",
                    value: null,
                    reason: null,
                    listeners: [],
                    then: function(u) {
                        l.listeners.push(u)
                    }
                };
                D.T !== null ? a(!0) : l.isTransition = !1, n(l), a = e.pending, a === null ? (l.next = e.pending = l, dh(e, l)) : (l.next = a.next, e.pending = a.next = l)
            }
        }

        function dh(t, e) {
            var a = e.action,
                n = e.payload,
                i = t.state;
            if (e.isTransition) {
                var l = D.T,
                    u = {};
                D.T = u;
                try {
                    var s = a(i, n),
                        r = D.S;
                    r !== null && r(u, s), ff(t, e, s)
                } catch (o) {
                    wr(t, e, o)
                } finally {
                    l !== null && u.types !== null && (l.types = u.types), D.T = l
                }
            } else try {
                l = a(i, n), ff(t, e, l)
            } catch (o) {
                wr(t, e, o)
            }
        }

        function ff(t, e, a) {
            a !== null && typeof a == "object" && typeof a.then == "function" ? a.then(function(n) {
                df(t, e, n)
            }, function(n) {
                return wr(t, e, n)
            }) : df(t, e, a)
        }

        function df(t, e, a) {
            e.status = "fulfilled", e.value = a, hh(e), t.state = a, e = t.pending, e !== null && (a = e.next, a === e ? t.pending = null : (a = a.next, e.next = a, dh(t, a)))
        }

        function wr(t, e, a) {
            var n = t.pending;
            if (t.pending = null, n !== null) {
                n = n.next;
                do e.status = "rejected", e.reason = a, hh(e), e = e.next; while (e !== n)
            }
            t.action = null
        }

        function hh(t) {
            t = t.listeners;
            for (var e = 0; e < t.length; e++)(0, t[e])()
        }

        function mh(t, e) {
            return e
        }

        function hf(t, e) {
            if (L) {
                var a = J.formState;
                if (a !== null) {
                    t: {
                        var n = _;
                        if (L) {
                            if (I) {
                                e: {
                                    for (var i = I, l = re; i.nodeType !== 8;) {
                                        if (!l) {
                                            i = null;
                                            break e
                                        }
                                        if (i = ce(i.nextSibling), i === null) {
                                            i = null;
                                            break e
                                        }
                                    }
                                    l = i.data,
                                    i = l === "F!" || l === "F" ? i : null
                                }
                                if (i) {
                                    I = ce(i.nextSibling), n = i.data === "F!";
                                    break t
                                }
                            }
                            va(n)
                        }
                        n = !1
                    }
                    n && (e = a[0])
                }
            }
            return a = _t(), a.memoizedState = a.baseState = e, n = {
                pending: null,
                lanes: 0,
                dispatch: null,
                lastRenderedReducer: mh,
                lastRenderedState: e
            }, a.queue = n, a = Dh.bind(null, _, n), n.dispatch = a, n = xr(!1), l = Co.bind(null, _, !1, n.queue), n = _t(), i = {
                state: e,
                dispatch: null,
                action: t,
                pending: null
            }, n.queue = i, a = Cy.bind(null, _, i, l, a), i.dispatch = a, n.memoizedState = t, [e, a, !1]
        }

        function mf(t) {
            var e = ct();
            return ph(e, X, t)
        }

        function ph(t, e, a) {
            if (e = ko(t, e, mh)[0], t = Dl(je)[0], typeof e == "object" && e !== null && typeof e.then == "function") try {
                var n = Qi(e)
            } catch (u) {
                throw u === Gn ? Su : u
            } else n = e;
            e = ct();
            var i = e.queue,
                l = i.dispatch;
            return a !== e.memoizedState && (_.flags |= 2048, Rn(9, {
                destroy: void 0
            }, Dy.bind(null, i, a), null)), [n, l, t]
        }

        function Dy(t, e) {
            t.action = e
        }

        function pf(t) {
            var e = ct(),
                a = X;
            if (a !== null) return ph(e, a, t);
            ct(), e = e.memoizedState, a = ct();
            var n = a.queue.dispatch;
            return a.memoizedState = t, [e, n, !1]
        }

        function Rn(t, e, a, n) {
            return t = {
                tag: t,
                create: a,
                deps: n,
                inst: e,
                next: null
            }, e = _.updateQueue, e === null && (e = Tu(), _.updateQueue = e), a = e.lastEffect, a === null ? e.lastEffect = t.next = t : (n = a.next, a.next = t, t.next = n, e.lastEffect = t), t
        }

        function yh() {
            return ct().memoizedState
        }

        function Rl(t, e, a, n) {
            var i = _t();
            _.flags |= t, i.memoizedState = Rn(1 | e, {
                destroy: void 0
            }, a, n === void 0 ? null : n)
        }

        function Mu(t, e, a, n) {
            var i = ct();
            n = n === void 0 ? null : n;
            var l = i.memoizedState.inst;
            X !== null && n !== null && go(n, X.memoizedState.deps) ? i.memoizedState = Rn(e, l, a, n) : (_.flags |= t, i.memoizedState = Rn(1 | e, l, a, n))
        }

        function yf(t, e) {
            Rl(8390656, 8, t, e)
        }

        function Ao(t, e) {
            Mu(2048, 8, t, e)
        }

        function Ry(t) {
            _.flags |= 4;
            var e = _.updateQueue;
            if (e === null) e = Tu(), _.updateQueue = e, e.events = [t];
            else {
                var a = e.events;
                a === null ? e.events = [t] : a.push(t)
            }
        }

        function vh(t) {
            var e = ct().memoizedState;
            return Ry({
                    ref: e,
                    nextImpl: t
                }),
                function() {
                    if ((G & 2) !== 0) throw Error(T(440));
                    return e.impl.apply(void 0, arguments)
                }
        }

        function gh(t, e) {
            return Mu(4, 2, t, e)
        }

        function bh(t, e) {
            return Mu(4, 4, t, e)
        }

        function Sh(t, e) {
            if (typeof e == "function") {
                t = t();
                var a = e(t);
                return function() {
                    typeof a == "function" ? a() : e(null)
                }
            }
            if (e != null) return t = t(), e.current = t,
                function() {
                    e.current = null
                }
        }

        function Th(t, e, a) {
            a = a != null ? a.concat([t]) : null, Mu(4, 4, Sh.bind(null, e, t), a)
        }

        function xo() {}

        function Eh(t, e) {
            var a = ct();
            e = e === void 0 ? null : e;
            var n = a.memoizedState;
            return e !== null && go(e, n[1]) ? n[0] : (a.memoizedState = [t, e], t)
        }

        function Mh(t, e) {
            var a = ct();
            e = e === void 0 ? null : e;
            var n = a.memoizedState;
            if (e !== null && go(e, n[1])) return n[0];
            if (n = t(), Va) {
                aa(!0);
                try {
                    t()
                } finally {
                    aa(!1)
                }
            }
            return a.memoizedState = [n, e], n
        }

        function wo(t, e, a) {
            return a === void 0 || (Ve & 1073741824) !== 0 && (q & 261930) === 0 ? t.memoizedState = e : (t.memoizedState = a, t = fm(), _.lanes |= t, ba |= t, a)
        }

        function kh(t, e, a, n) {
            return $t(a, e) ? a : Dn.current !== null ? (t = wo(t, a, n), $t(t, e) || (pt = !0), t) : (Ve & 42) === 0 || (Ve & 1073741824) !== 0 && (q & 261930) === 0 ? (pt = !0, t.memoizedState = a) : (t = fm(), _.lanes |= t, ba |= t, e)
        }

        function Ah(t, e, a, n, i) {
            var l = Y.p;
            Y.p = l !== 0 && 8 > l ? l : 8;
            var u = D.T,
                s = {};
            D.T = s, Co(t, !1, e, a);
            try {
                var r = i(),
                    o = D.S;
                if (o !== null && o(s, r), r !== null && typeof r == "object" && typeof r.then == "function") {
                    var d = xy(r, n);
                    vi(t, e, d, Pt(t))
                } else vi(t, e, n, Pt(t))
            } catch (h) {
                vi(t, e, {
                    then: function() {},
                    status: "rejected",
                    reason: h
                }, Pt())
            } finally {
                Y.p = l, u !== null && s.types !== null && (u.types = s.types), D.T = u
            }
        }

        function Oy() {}

        function zr(t, e, a, n) {
            if (t.tag !== 5) throw Error(T(476));
            var i = xh(t).queue;
            Ah(t, i, e, _a, a === null ? Oy : function() {
                return wh(t), a(n)
            })
        }

        function xh(t) {
            var e = t.memoizedState;
            if (e !== null) return e;
            e = {
                memoizedState: _a,
                baseState: _a,
                baseQueue: null,
                queue: {
                    pending: null,
                    lanes: 0,
                    dispatch: null,
                    lastRenderedReducer: je,
                    lastRenderedState: _a
                },
                next: null
            };
            var a = {};
            return e.next = {
                memoizedState: a,
                baseState: a,
                baseQueue: null,
                queue: {
                    pending: null,
                    lanes: 0,
                    dispatch: null,
                    lastRenderedReducer: je,
                    lastRenderedState: a
                },
                next: null
            }, t.memoizedState = e, t = t.alternate, t !== null && (t.memoizedState = e), e
        }

        function wh(t) {
            var e = xh(t);
            e.next === null && (e = t.alternate.memoizedState), vi(t, e.next.queue, {}, Pt())
        }

        function zo() {
            return xt(_i)
        }

        function zh() {
            return ct().memoizedState
        }

        function Ch() {
            return ct().memoizedState
        }

        function Uy(t) {
            for (var e = t.return; e !== null;) {
                switch (e.tag) {
                    case 24:
                    case 3:
                        var a = Pt();
                        t = oa(a);
                        var n = ca(e, t, a);
                        n !== null && (Gt(n, e, a), mi(n, e, a)), e = {
                            cache: ho()
                        }, t.payload = e;
                        return
                }
                e = e.return
            }
        }

        function _y(t, e, a) {
            var n = Pt();
            a = {
                lane: n,
                revertLane: 0,
                gesture: null,
                action: a,
                hasEagerState: !1,
                eagerState: null,
                next: null
            }, ku(t) ? Rh(e, a) : (a = ro(t, e, a, n), a !== null && (Gt(a, t, n), Oh(a, e, n)))
        }

        function Dh(t, e, a) {
            var n = Pt();
            vi(t, e, a, n)
        }

        function vi(t, e, a, n) {
            var i = {
                lane: n,
                revertLane: 0,
                gesture: null,
                action: a,
                hasEagerState: !1,
                eagerState: null,
                next: null
            };
            if (ku(t)) Rh(e, i);
            else {
                var l = t.alternate;
                if (t.lanes === 0 && (l === null || l.lanes === 0) && (l = e.lastRenderedReducer, l !== null)) try {
                    var u = e.lastRenderedState,
                        s = l(u, a);
                    if (i.hasEagerState = !0, i.eagerState = s, $t(s, u)) return bu(t, e, i, 0), J === null && gu(), !1
                } catch {}
                if (a = ro(t, e, i, n), a !== null) return Gt(a, t, n), Oh(a, e, n), !0
            }
            return !1
        }

        function Co(t, e, a, n) {
            if (n = {
                    lane: 2,
                    revertLane: qo(),
                    gesture: null,
                    action: n,
                    hasEagerState: !1,
                    eagerState: null,
                    next: null
                }, ku(t)) {
                if (e) throw Error(T(479))
            } else e = ro(t, a, n, 2), e !== null && Gt(e, t, 2)
        }

        function ku(t) {
            var e = t.alternate;
            return t === _ || e !== null && e === _
        }

        function Rh(t, e) {
            kn = $l = !0;
            var a = t.pending;
            a === null ? e.next = e : (e.next = a.next, a.next = e), t.pending = e
        }

        function Oh(t, e, a) {
            if ((a & 4194048) !== 0) {
                var n = e.lanes;
                n &= t.pendingLanes, a |= n, e.lanes = a, vd(t, a)
            }
        }
        var Ri = {
            readContext: xt,
            use: Eu,
            useCallback: ut,
            useContext: ut,
            useEffect: ut,
            useImperativeHandle: ut,
            useLayoutEffect: ut,
            useInsertionEffect: ut,
            useMemo: ut,
            useReducer: ut,
            useRef: ut,
            useState: ut,
            useDebugValue: ut,
            useDeferredValue: ut,
            useTransition: ut,
            useSyncExternalStore: ut,
            useId: ut,
            useHostTransitionStatus: ut,
            useFormState: ut,
            useActionState: ut,
            useOptimistic: ut,
            useMemoCache: ut,
            useCacheRefresh: ut
        };
        Ri.useEffectEvent = ut;
        var Uh = {
                readContext: xt,
                use: Eu,
                useCallback: function(t, e) {
                    return _t().memoizedState = [t, e === void 0 ? null : e], t
                },
                useContext: xt,
                useEffect: yf,
                useImperativeHandle: function(t, e, a) {
                    a = a != null ? a.concat([t]) : null, Rl(4194308, 4, Sh.bind(null, e, t), a)
                },
                useLayoutEffect: function(t, e) {
                    return Rl(4194308, 4, t, e)
                },
                useInsertionEffect: function(t, e) {
                    Rl(4, 2, t, e)
                },
                useMemo: function(t, e) {
                    var a = _t();
                    e = e === void 0 ? null : e;
                    var n = t();
                    if (Va) {
                        aa(!0);
                        try {
                            t()
                        } finally {
                            aa(!1)
                        }
                    }
                    return a.memoizedState = [n, e], n
                },
                useReducer: function(t, e, a) {
                    var n = _t();
                    if (a !== void 0) {
                        var i = a(e);
                        if (Va) {
                            aa(!0);
                            try {
                                a(e)
                            } finally {
                                aa(!1)
                            }
                        }
                    } else i = e;
                    return n.memoizedState = n.baseState = i, t = {
                        pending: null,
                        lanes: 0,
                        dispatch: null,
                        lastRenderedReducer: t,
                        lastRenderedState: i
                    }, n.queue = t, t = t.dispatch = _y.bind(null, _, t), [n.memoizedState, t]
                },
                useRef: function(t) {
                    var e = _t();
                    return t = {
                        current: t
                    }, e.memoizedState = t
                },
                useState: function(t) {
                    t = xr(t);
                    var e = t.queue,
                        a = Dh.bind(null, _, e);
                    return e.dispatch = a, [t.memoizedState, a]
                },
                useDebugValue: xo,
                useDeferredValue: function(t, e) {
                    var a = _t();
                    return wo(a, t, e)
                },
                useTransition: function() {
                    var t = xr(!1);
                    return t = Ah.bind(null, _, t.queue, !0, !1), _t().memoizedState = t, [!1, t]
                },
                useSyncExternalStore: function(t, e, a) {
                    var n = _,
                        i = _t();
                    if (L) {
                        if (a === void 0) throw Error(T(407));
                        a = a()
                    } else {
                        if (a = e(), J === null) throw Error(T(349));
                        (q & 127) !== 0 || uh(n, e, a)
                    }
                    i.memoizedState = a;
                    var l = {
                        value: a,
                        getSnapshot: e
                    };
                    return i.queue = l, yf(rh.bind(null, n, l, t), [t]), n.flags |= 2048, Rn(9, {
                        destroy: void 0
                    }, sh.bind(null, n, l, a, e), null), a
                },
                useId: function() {
                    var t = _t(),
                        e = J.identifierPrefix;
                    if (L) {
                        var a = Se,
                            n = be;
                        a = (n & ~(1 << 32 - Ft(n) - 1)).toString(32) + a, e = "_" + e + "R_" + a, a = Wl++, 0 < a && (e += "H" + a.toString(32)), e += "_"
                    } else a = wy++, e = "_" + e + "r_" + a.toString(32) + "_";
                    return t.memoizedState = e
                },
                useHostTransitionStatus: zo,
                useFormState: hf,
                useActionState: hf,
                useOptimistic: function(t) {
                    var e = _t();
                    e.memoizedState = e.baseState = t;
                    var a = {
                        pending: null,
                        lanes: 0,
                        dispatch: null,
                        lastRenderedReducer: null,
                        lastRenderedState: null
                    };
                    return e.queue = a, e = Co.bind(null, _, !0, a), a.dispatch = e, [t, e]
                },
                useMemoCache: Mo,
                useCacheRefresh: function() {
                    return _t().memoizedState = Uy.bind(null, _)
                },
                useEffectEvent: function(t) {
                    var e = _t(),
                        a = {
                            impl: t
                        };
                    return e.memoizedState = a,
                        function() {
                            if ((G & 2) !== 0) throw Error(T(440));
                            return a.impl.apply(void 0, arguments)
                        }
                }
            },
            Do = {
                readContext: xt,
                use: Eu,
                useCallback: Eh,
                useContext: xt,
                useEffect: Ao,
                useImperativeHandle: Th,
                useInsertionEffect: gh,
                useLayoutEffect: bh,
                useMemo: Mh,
                useReducer: Dl,
                useRef: yh,
                useState: function() {
                    return Dl(je)
                },
                useDebugValue: xo,
                useDeferredValue: function(t, e) {
                    var a = ct();
                    return kh(a, X.memoizedState, t, e)
                },
                useTransition: function() {
                    var t = Dl(je)[0],
                        e = ct().memoizedState;
                    return [typeof t == "boolean" ? t : Qi(t), e]
                },
                useSyncExternalStore: lh,
                useId: zh,
                useHostTransitionStatus: zo,
                useFormState: mf,
                useActionState: mf,
                useOptimistic: function(t, e) {
                    var a = ct();
                    return fh(a, X, t, e)
                },
                useMemoCache: Mo,
                useCacheRefresh: Ch
            };
        Do.useEffectEvent = vh;
        var _h = {
            readContext: xt,
            use: Eu,
            useCallback: Eh,
            useContext: xt,
            useEffect: Ao,
            useImperativeHandle: Th,
            useInsertionEffect: gh,
            useLayoutEffect: bh,
            useMemo: Mh,
            useReducer: Ns,
            useRef: yh,
            useState: function() {
                return Ns(je)
            },
            useDebugValue: xo,
            useDeferredValue: function(t, e) {
                var a = ct();
                return X === null ? wo(a, t, e) : kh(a, X.memoizedState, t, e)
            },
            useTransition: function() {
                var t = Ns(je)[0],
                    e = ct().memoizedState;
                return [typeof t == "boolean" ? t : Qi(t), e]
            },
            useSyncExternalStore: lh,
            useId: zh,
            useHostTransitionStatus: zo,
            useFormState: pf,
            useActionState: pf,
            useOptimistic: function(t, e) {
                var a = ct();
                return X !== null ? fh(a, X, t, e) : (a.baseState = t, [t, a.queue.dispatch])
            },
            useMemoCache: Mo,
            useCacheRefresh: Ch
        };
        _h.useEffectEvent = vh;

        function Hs(t, e, a, n) {
            e = t.memoizedState, a = a(n, e), a = a == null ? e : tt({}, e, a), t.memoizedState = a, t.lanes === 0 && (t.updateQueue.baseState = a)
        }
        var Cr = {
            enqueueSetState: function(t, e, a) {
                t = t._reactInternals;
                var n = Pt(),
                    i = oa(n);
                i.payload = e, a != null && (i.callback = a), e = ca(t, i, n), e !== null && (Gt(e, t, n), mi(e, t, n))
            },
            enqueueReplaceState: function(t, e, a) {
                t = t._reactInternals;
                var n = Pt(),
                    i = oa(n);
                i.tag = 1, i.payload = e, a != null && (i.callback = a), e = ca(t, i, n), e !== null && (Gt(e, t, n), mi(e, t, n))
            },
            enqueueForceUpdate: function(t, e) {
                t = t._reactInternals;
                var a = Pt(),
                    n = oa(a);
                n.tag = 2, e != null && (n.callback = e), e = ca(t, n, a), e !== null && (Gt(e, t, a), mi(e, t, a))
            }
        };

        function vf(t, e, a, n, i, l, u) {
            return t = t.stateNode, typeof t.shouldComponentUpdate == "function" ? t.shouldComponentUpdate(n, l, u) : e.prototype && e.prototype.isPureReactComponent ? !xi(a, n) || !xi(i, l) : !0
        }

        function gf(t, e, a, n) {
            t = e.state, typeof e.componentWillReceiveProps == "function" && e.componentWillReceiveProps(a, n), typeof e.UNSAFE_componentWillReceiveProps == "function" && e.UNSAFE_componentWillReceiveProps(a, n), e.state !== t && Cr.enqueueReplaceState(e, e.state, null)
        }

        function ja(t, e) {
            var a = e;
            if ("ref" in e) {
                a = {};
                for (var n in e) n !== "ref" && (a[n] = e[n])
            }
            if (t = t.defaultProps) {
                a === e && (a = tt({}, a));
                for (var i in t) a[i] === void 0 && (a[i] = t[i])
            }
            return a
        }

        function Bh(t) {
            Ql(t)
        }

        function Nh(t) {
            console.error(t)
        }

        function Hh(t) {
            Ql(t)
        }

        function Il(t, e) {
            try {
                var a = t.onUncaughtError;
                a(e.value, {
                    componentStack: e.stack
                })
            } catch (n) {
                setTimeout(function() {
                    throw n
                })
            }
        }

        function bf(t, e, a) {
            try {
                var n = t.onCaughtError;
                n(a.value, {
                    componentStack: a.stack,
                    errorBoundary: e.tag === 1 ? e.stateNode : null
                })
            } catch (i) {
                setTimeout(function() {
                    throw i
                })
            }
        }

        function Dr(t, e, a) {
            return a = oa(a), a.tag = 3, a.payload = {
                element: null
            }, a.callback = function() {
                Il(t, e)
            }, a
        }

        function qh(t) {
            return t = oa(t), t.tag = 3, t
        }

        function Lh(t, e, a, n) {
            var i = a.type.getDerivedStateFromError;
            if (typeof i == "function") {
                var l = n.value;
                t.payload = function() {
                    return i(l)
                }, t.callback = function() {
                    bf(e, a, n)
                }
            }
            var u = a.stateNode;
            u !== null && typeof u.componentDidCatch == "function" && (t.callback = function() {
                bf(e, a, n), typeof i != "function" && (fa === null ? fa = new Set([this]) : fa.add(this));
                var s = n.stack;
                this.componentDidCatch(n.value, {
                    componentStack: s !== null ? s : ""
                })
            })
        }

        function By(t, e, a, n, i) {
            if (a.flags |= 32768, n !== null && typeof n == "object" && typeof n.then == "function") {
                if (e = a.alternate, e !== null && Ln(e, a, i, !0), a = Wt.current, a !== null) {
                    switch (a.tag) {
                        case 31:
                        case 13:
                            return oe === null ? iu() : a.alternate === null && st === 0 && (st = 3), a.flags &= -257, a.flags |= 65536, a.lanes = i, n === Jl ? a.flags |= 16384 : (e = a.updateQueue, e === null ? a.updateQueue = new Set([n]) : e.add(n), Js(t, n, i)), !1;
                        case 22:
                            return a.flags |= 65536, n === Jl ? a.flags |= 16384 : (e = a.updateQueue, e === null ? (e = {
                                transitions: null,
                                markerInstances: null,
                                retryQueue: new Set([n])
                            }, a.updateQueue = e) : (a = e.retryQueue, a === null ? e.retryQueue = new Set([n]) : a.add(n)), Js(t, n, i)), !1
                    }
                    throw Error(T(435, a.tag))
                }
                return Js(t, n, i), iu(), !1
            }
            if (L) return e = Wt.current, e !== null ? ((e.flags & 65536) === 0 && (e.flags |= 256), e.flags |= 65536, e.lanes = i, n !== vr && (t = Error(T(422), {
                cause: n
            }), zi(se(t, a)))) : (n !== vr && (e = Error(T(423), {
                cause: n
            }), zi(se(e, a))), t = t.current.alternate, t.flags |= 65536, i &= -i, t.lanes |= i, n = se(n, a), i = Dr(t.stateNode, n, i), Bs(t, i), st !== 4 && (st = 2)), !1;
            var l = Error(T(520), {
                cause: n
            });
            if (l = se(l, a), Si === null ? Si = [l] : Si.push(l), st !== 4 && (st = 2), e === null) return !0;
            n = se(n, a), a = e;
            do {
                switch (a.tag) {
                    case 3:
                        return a.flags |= 65536, t = i & -i, a.lanes |= t, t = Dr(a.stateNode, n, t), Bs(a, t), !1;
                    case 1:
                        if (e = a.type, l = a.stateNode, (a.flags & 128) === 0 && (typeof e.getDerivedStateFromError == "function" || l !== null && typeof l.componentDidCatch == "function" && (fa === null || !fa.has(l)))) return a.flags |= 65536, i &= -i, a.lanes |= i, i = qh(i), Lh(i, t, a, n), Bs(a, i), !1
                }
                a = a.return
            } while (a !== null);
            return !1
        }
        var Ro = Error(T(461)),
            pt = !1;

        function Mt(t, e, a, n) {
            e.child = t === null ? Id(e, null, a, n) : Ya(e, t.child, a, n)
        }

        function Sf(t, e, a, n, i) {
            a = a.render;
            var l = e.ref;
            if ("ref" in n) {
                var u = {};
                for (var s in n) s !== "ref" && (u[s] = n[s])
            } else u = n;
            return Ga(e), n = bo(t, e, a, u, l, i), s = So(), t !== null && !pt ? (To(t, e, i), Qe(t, e, i)) : (L && s && co(e), e.flags |= 1, Mt(t, e, n, i), e.child)
        }

        function Tf(t, e, a, n, i) {
            if (t === null) {
                var l = a.type;
                return typeof l == "function" && !oo(l) && l.defaultProps === void 0 && a.compare === null ? (e.tag = 15, e.type = l, Gh(t, e, l, n, i)) : (t = zl(a.type, null, n, e, e.mode, i), t.ref = e.ref, t.return = e, e.child = t)
            }
            if (l = t.child, !Oo(t, i)) {
                var u = l.memoizedProps;
                if (a = a.compare, a = a !== null ? a : xi, a(u, n) && t.ref === e.ref) return Qe(t, e, i)
            }
            return e.flags |= 1, t = qe(l, n), t.ref = e.ref, t.return = e, e.child = t
        }

        function Gh(t, e, a, n, i) {
            if (t !== null) {
                var l = t.memoizedProps;
                if (xi(l, n) && t.ref === e.ref)
                    if (pt = !1, e.pendingProps = n = l, Oo(t, i))(t.flags & 131072) !== 0 && (pt = !0);
                    else return e.lanes = t.lanes, Qe(t, e, i)
            }
            return Rr(t, e, a, n, i)
        }

        function Yh(t, e, a, n) {
            var i = n.children,
                l = t !== null ? t.memoizedState : null;
            if (t === null && e.stateNode === null && (e.stateNode = {
                    _visibility: 1,
                    _pendingMarkers: null,
                    _retryCache: null,
                    _transitions: null
                }), n.mode === "hidden") {
                if ((e.flags & 128) !== 0) {
                    if (l = l !== null ? l.baseLanes | a : a, t !== null) {
                        for (n = e.child = t.child, i = 0; n !== null;) i = i | n.lanes | n.childLanes, n = n.sibling;
                        n = i & ~l
                    } else n = 0, e.child = null;
                    return Ef(t, e, l, a, n)
                }
                if ((a & 536870912) !== 0) e.memoizedState = {
                    baseLanes: 0,
                    cachePool: null
                }, t !== null && Cl(e, l !== null ? l.cachePool : null), l !== null ? cf(e, l) : kr(), ah(e);
                else return n = e.lanes = 536870912, Ef(t, e, l !== null ? l.baseLanes | a : a, a, n)
            } else l !== null ? (Cl(e, l.cachePool), cf(e, l), ta(e), e.memoizedState = null) : (t !== null && Cl(e, null), kr(), ta(e));
            return Mt(t, e, i, a), e.child
        }

        function ri(t, e) {
            return t !== null && t.tag === 22 || e.stateNode !== null || (e.stateNode = {
                _visibility: 1,
                _pendingMarkers: null,
                _retryCache: null,
                _transitions: null
            }), e.sibling
        }

        function Ef(t, e, a, n, i) {
            var l = mo();
            return l = l === null ? null : {
                parent: mt._currentValue,
                pool: l
            }, e.memoizedState = {
                baseLanes: a,
                cachePool: l
            }, t !== null && Cl(e, null), kr(), ah(e), t !== null && Ln(t, e, n, !0), e.childLanes = i, null
        }

        function Ol(t, e) {
            return e = tu({
                mode: e.mode,
                children: e.children
            }, t.mode), e.ref = t.ref, t.child = e, e.return = t, e
        }

        function Mf(t, e, a) {
            return Ya(e, t.child, null, a), t = Ol(e, e.pendingProps), t.flags |= 2, Qt(e), e.memoizedState = null, t
        }

        function Ny(t, e, a) {
            var n = e.pendingProps,
                i = (e.flags & 128) !== 0;
            if (e.flags &= -129, t === null) {
                if (L) {
                    if (n.mode === "hidden") return t = Ol(e, n), e.lanes = 536870912, ri(null, t);
                    if (Ar(e), (t = I) ? (t = Um(t, re), t = t !== null && t.data === "&" ? t : null, t !== null && (e.memoizedState = {
                            dehydrated: t,
                            treeContext: ya !== null ? {
                                id: be,
                                overflow: Se
                            } : null,
                            retryLane: 536870912,
                            hydrationErrors: null
                        }, a = Zd(t), a.return = e, e.child = a, At = e, I = null)) : t = null, t === null) throw va(e);
                    return e.lanes = 536870912, null
                }
                return Ol(e, n)
            }
            var l = t.memoizedState;
            if (l !== null) {
                var u = l.dehydrated;
                if (Ar(e), i)
                    if (e.flags & 256) e.flags &= -257, e = Mf(t, e, a);
                    else if (e.memoizedState !== null) e.child = t.child, e.flags |= 128, e = null;
                else throw Error(T(558));
                else if (pt || Ln(t, e, a, !1), i = (a & t.childLanes) !== 0, pt || i) {
                    if (n = J, n !== null && (u = gd(n, a), u !== 0 && u !== l.retryLane)) throw l.retryLane = u, Ka(t, u), Gt(n, t, u), Ro;
                    iu(), e = Mf(t, e, a)
                } else t = l.treeContext, I = ce(u.nextSibling), At = e, L = !0, ra = null, re = !1, t !== null && Jd(e, t), e = Ol(e, n), e.flags |= 4096;
                return e
            }
            return t = qe(t.child, {
                mode: n.mode,
                children: n.children
            }), t.ref = e.ref, e.child = t, t.return = e, t
        }

        function Ul(t, e) {
            var a = e.ref;
            if (a === null) t !== null && t.ref !== null && (e.flags |= 4194816);
            else {
                if (typeof a != "function" && typeof a != "object") throw Error(T(284));
                (t === null || t.ref !== a) && (e.flags |= 4194816)
            }
        }

        function Rr(t, e, a, n, i) {
            return Ga(e), a = bo(t, e, a, n, void 0, i), n = So(), t !== null && !pt ? (To(t, e, i), Qe(t, e, i)) : (L && n && co(e), e.flags |= 1, Mt(t, e, a, i), e.child)
        }

        function kf(t, e, a, n, i, l) {
            return Ga(e), e.updateQueue = null, a = ih(e, n, a, i), nh(t), n = So(), t !== null && !pt ? (To(t, e, l), Qe(t, e, l)) : (L && n && co(e), e.flags |= 1, Mt(t, e, a, l), e.child)
        }

        function Af(t, e, a, n, i) {
            if (Ga(e), e.stateNode === null) {
                var l = pn,
                    u = a.contextType;
                typeof u == "object" && u !== null && (l = xt(u)), l = new a(n, l), e.memoizedState = l.state !== null && l.state !== void 0 ? l.state : null, l.updater = Cr, e.stateNode = l, l._reactInternals = e, l = e.stateNode, l.props = n, l.state = e.memoizedState, l.refs = {}, yo(e), u = a.contextType, l.context = typeof u == "object" && u !== null ? xt(u) : pn, l.state = e.memoizedState, u = a.getDerivedStateFromProps, typeof u == "function" && (Hs(e, a, u, n), l.state = e.memoizedState), typeof a.getDerivedStateFromProps == "function" || typeof l.getSnapshotBeforeUpdate == "function" || typeof l.UNSAFE_componentWillMount != "function" && typeof l.componentWillMount != "function" || (u = l.state, typeof l.componentWillMount == "function" && l.componentWillMount(), typeof l.UNSAFE_componentWillMount == "function" && l.UNSAFE_componentWillMount(), u !== l.state && Cr.enqueueReplaceState(l, l.state, null), yi(e, n, l, i), pi(), l.state = e.memoizedState), typeof l.componentDidMount == "function" && (e.flags |= 4194308), n = !0
            } else if (t === null) {
                l = e.stateNode;
                var s = e.memoizedProps,
                    r = ja(a, s);
                l.props = r;
                var o = l.context,
                    d = a.contextType;
                u = pn, typeof d == "object" && d !== null && (u = xt(d));
                var h = a.getDerivedStateFromProps;
                d = typeof h == "function" || typeof l.getSnapshotBeforeUpdate == "function", s = e.pendingProps !== s, d || typeof l.UNSAFE_componentWillReceiveProps != "function" && typeof l.componentWillReceiveProps != "function" || (s || o !== u) && gf(e, l, n, u), $e = !1;
                var c = e.memoizedState;
                l.state = c, yi(e, n, l, i), pi(), o = e.memoizedState, s || c !== o || $e ? (typeof h == "function" && (Hs(e, a, h, n), o = e.memoizedState), (r = $e || vf(e, a, r, n, c, o, u)) ? (d || typeof l.UNSAFE_componentWillMount != "function" && typeof l.componentWillMount != "function" || (typeof l.componentWillMount == "function" && l.componentWillMount(), typeof l.UNSAFE_componentWillMount == "function" && l.UNSAFE_componentWillMount()), typeof l.componentDidMount == "function" && (e.flags |= 4194308)) : (typeof l.componentDidMount == "function" && (e.flags |= 4194308), e.memoizedProps = n, e.memoizedState = o), l.props = n, l.state = o, l.context = u, n = r) : (typeof l.componentDidMount == "function" && (e.flags |= 4194308), n = !1)
            } else {
                l = e.stateNode, Er(t, e), u = e.memoizedProps, d = ja(a, u), l.props = d, h = e.pendingProps, c = l.context, o = a.contextType, r = pn, typeof o == "object" && o !== null && (r = xt(o)), s = a.getDerivedStateFromProps, (o = typeof s == "function" || typeof l.getSnapshotBeforeUpdate == "function") || typeof l.UNSAFE_componentWillReceiveProps != "function" && typeof l.componentWillReceiveProps != "function" || (u !== h || c !== r) && gf(e, l, n, r), $e = !1, c = e.memoizedState, l.state = c, yi(e, n, l, i), pi();
                var p = e.memoizedState;
                u !== h || c !== p || $e || t !== null && t.dependencies !== null && Kl(t.dependencies) ? (typeof s == "function" && (Hs(e, a, s, n), p = e.memoizedState), (d = $e || vf(e, a, d, n, c, p, r) || t !== null && t.dependencies !== null && Kl(t.dependencies)) ? (o || typeof l.UNSAFE_componentWillUpdate != "function" && typeof l.componentWillUpdate != "function" || (typeof l.componentWillUpdate == "function" && l.componentWillUpdate(n, p, r), typeof l.UNSAFE_componentWillUpdate == "function" && l.UNSAFE_componentWillUpdate(n, p, r)), typeof l.componentDidUpdate == "function" && (e.flags |= 4), typeof l.getSnapshotBeforeUpdate == "function" && (e.flags |= 1024)) : (typeof l.componentDidUpdate != "function" || u === t.memoizedProps && c === t.memoizedState || (e.flags |= 4), typeof l.getSnapshotBeforeUpdate != "function" || u === t.memoizedProps && c === t.memoizedState || (e.flags |= 1024), e.memoizedProps = n, e.memoizedState = p), l.props = n, l.state = p, l.context = r, n = d) : (typeof l.componentDidUpdate != "function" || u === t.memoizedProps && c === t.memoizedState || (e.flags |= 4), typeof l.getSnapshotBeforeUpdate != "function" || u === t.memoizedProps && c === t.memoizedState || (e.flags |= 1024), n = !1)
            }
            return l = n, Ul(t, e), n = (e.flags & 128) !== 0, l || n ? (l = e.stateNode, a = n && typeof a.getDerivedStateFromError != "function" ? null : l.render(), e.flags |= 1, t !== null && n ? (e.child = Ya(e, t.child, null, i), e.child = Ya(e, null, a, i)) : Mt(t, e, a, i), e.memoizedState = l.state, t = e.child) : t = Qe(t, e, i), t
        }

        function xf(t, e, a, n) {
            return La(), e.flags |= 256, Mt(t, e, a, n), e.child
        }
        var qs = {
            dehydrated: null,
            treeContext: null,
            retryLane: 0,
            hydrationErrors: null
        };

        function Ls(t) {
            return {
                baseLanes: t,
                cachePool: Pd()
            }
        }

        function Gs(t, e, a) {
            return t = t !== null ? t.childLanes & ~a : 0, e && (t |= Zt), t
        }

        function Vh(t, e, a) {
            var n = e.pendingProps,
                i = !1,
                l = (e.flags & 128) !== 0,
                u;
            if ((u = l) || (u = t !== null && t.memoizedState === null ? !1 : (ot.current & 2) !== 0), u && (i = !0, e.flags &= -129), u = (e.flags & 32) !== 0, e.flags &= -33, t === null) {
                if (L) {
                    if (i ? Ie(e) : ta(e), (t = I) ? (t = Um(t, re), t = t !== null && t.data !== "&" ? t : null, t !== null && (e.memoizedState = {
                            dehydrated: t,
                            treeContext: ya !== null ? {
                                id: be,
                                overflow: Se
                            } : null,
                            retryLane: 536870912,
                            hydrationErrors: null
                        }, a = Zd(t), a.return = e, e.child = a, At = e, I = null)) : t = null, t === null) throw va(e);
                    return Xr(t) ? e.lanes = 32 : e.lanes = 536870912, null
                }
                var s = n.children;
                return n = n.fallback, i ? (ta(e), i = e.mode, s = tu({
                    mode: "hidden",
                    children: s
                }, i), n = Ba(n, i, a, null), s.return = e, n.return = e, s.sibling = n, e.child = s, n = e.child, n.memoizedState = Ls(a), n.childLanes = Gs(t, u, a), e.memoizedState = qs, ri(null, n)) : (Ie(e), Or(e, s))
            }
            var r = t.memoizedState;
            if (r !== null && (s = r.dehydrated, s !== null)) {
                if (l) e.flags & 256 ? (Ie(e), e.flags &= -257, e = Ys(t, e, a)) : e.memoizedState !== null ? (ta(e), e.child = t.child, e.flags |= 128, e = null) : (ta(e), s = n.fallback, i = e.mode, n = tu({
                    mode: "visible",
                    children: n.children
                }, i), s = Ba(s, i, a, null), s.flags |= 2, n.return = e, s.return = e, n.sibling = s, e.child = n, Ya(e, t.child, null, a), n = e.child, n.memoizedState = Ls(a), n.childLanes = Gs(t, u, a), e.memoizedState = qs, e = ri(null, n));
                else if (Ie(e), Xr(s)) {
                    if (u = s.nextSibling && s.nextSibling.dataset, u) var o = u.dgst;
                    u = o, n = Error(T(419)), n.stack = "", n.digest = u, zi({
                        value: n,
                        source: null,
                        stack: null
                    }), e = Ys(t, e, a)
                } else if (pt || Ln(t, e, a, !1), u = (a & t.childLanes) !== 0, pt || u) {
                    if (u = J, u !== null && (n = gd(u, a), n !== 0 && n !== r.retryLane)) throw r.retryLane = n, Ka(t, n), Gt(u, t, n), Ro;
                    Qr(s) || iu(), e = Ys(t, e, a)
                } else Qr(s) ? (e.flags |= 192, e.child = t.child, e = null) : (t = r.treeContext, I = ce(s.nextSibling), At = e, L = !0, ra = null, re = !1, t !== null && Jd(e, t), e = Or(e, n.children), e.flags |= 4096);
                return e
            }
            return i ? (ta(e), s = n.fallback, i = e.mode, r = t.child, o = r.sibling, n = qe(r, {
                mode: "hidden",
                children: n.children
            }), n.subtreeFlags = r.subtreeFlags & 65011712, o !== null ? s = qe(o, s) : (s = Ba(s, i, a, null), s.flags |= 2), s.return = e, n.return = e, n.sibling = s, e.child = n, ri(null, n), n = e.child, s = t.child.memoizedState, s === null ? s = Ls(a) : (i = s.cachePool, i !== null ? (r = mt._currentValue, i = i.parent !== r ? {
                parent: r,
                pool: r
            } : i) : i = Pd(), s = {
                baseLanes: s.baseLanes | a,
                cachePool: i
            }), n.memoizedState = s, n.childLanes = Gs(t, u, a), e.memoizedState = qs, ri(t.child, n)) : (Ie(e), a = t.child, t = a.sibling, a = qe(a, {
                mode: "visible",
                children: n.children
            }), a.return = e, a.sibling = null, t !== null && (u = e.deletions, u === null ? (e.deletions = [t], e.flags |= 16) : u.push(t)), e.child = a, e.memoizedState = null, a)
        }

        function Or(t, e) {
            return e = tu({
                mode: "visible",
                children: e
            }, t.mode), e.return = t, t.child = e
        }

        function tu(t, e) {
            return t = Xt(22, t, null, e), t.lanes = 0, t
        }

        function Ys(t, e, a) {
            return Ya(e, t.child, null, a), t = Or(e, e.pendingProps.children), t.flags |= 2, e.memoizedState = null, t
        }

        function wf(t, e, a) {
            t.lanes |= e;
            var n = t.alternate;
            n !== null && (n.lanes |= e), br(t.return, e, a)
        }

        function Vs(t, e, a, n, i, l) {
            var u = t.memoizedState;
            u === null ? t.memoizedState = {
                isBackwards: e,
                rendering: null,
                renderingStartTime: 0,
                last: n,
                tail: a,
                tailMode: i,
                treeForkCount: l
            } : (u.isBackwards = e, u.rendering = null, u.renderingStartTime = 0, u.last = n, u.tail = a, u.tailMode = i, u.treeForkCount = l)
        }

        function jh(t, e, a) {
            var n = e.pendingProps,
                i = n.revealOrder,
                l = n.tail;
            n = n.children;
            var u = ot.current,
                s = (u & 2) !== 0;
            if (s ? (u = u & 1 | 2, e.flags |= 128) : u &= 1, P(ot, u), Mt(t, e, n, a), n = L ? wi : 0, !s && t !== null && (t.flags & 128) !== 0) t: for (t = e.child; t !== null;) {
                if (t.tag === 13) t.memoizedState !== null && wf(t, a, e);
                else if (t.tag === 19) wf(t, a, e);
                else if (t.child !== null) {
                    t.child.return = t, t = t.child;
                    continue
                }
                if (t === e) break t;
                for (; t.sibling === null;) {
                    if (t.return === null || t.return === e) break t;
                    t = t.return
                }
                t.sibling.return = t.return, t = t.sibling
            }
            switch (i) {
                case "forwards":
                    for (a = e.child, i = null; a !== null;) t = a.alternate, t !== null && Pl(t) === null && (i = a), a = a.sibling;
                    a = i, a === null ? (i = e.child, e.child = null) : (i = a.sibling, a.sibling = null), Vs(e, !1, i, a, l, n);
                    break;
                case "backwards":
                case "unstable_legacy-backwards":
                    for (a = null, i = e.child, e.child = null; i !== null;) {
                        if (t = i.alternate, t !== null && Pl(t) === null) {
                            e.child = i;
                            break
                        }
                        t = i.sibling, i.sibling = a, a = i, i = t
                    }
                    Vs(e, !0, a, null, l, n);
                    break;
                case "together":
                    Vs(e, !1, null, null, void 0, n);
                    break;
                default:
                    e.memoizedState = null
            }
            return e.child
        }

        function Qe(t, e, a) {
            if (t !== null && (e.dependencies = t.dependencies), ba |= e.lanes, (a & e.childLanes) === 0)
                if (t !== null) {
                    if (Ln(t, e, a, !1), (a & e.childLanes) === 0) return null
                } else return null;
            if (t !== null && e.child !== t.child) throw Error(T(153));
            if (e.child !== null) {
                for (t = e.child, a = qe(t, t.pendingProps), e.child = a, a.return = e; t.sibling !== null;) t = t.sibling, a = a.sibling = qe(t, t.pendingProps), a.return = e;
                a.sibling = null
            }
            return e.child
        }

        function Oo(t, e) {
            return (t.lanes & e) !== 0 ? !0 : (t = t.dependencies, !!(t !== null && Kl(t)))
        }

        function Hy(t, e, a) {
            switch (e.tag) {
                case 3:
                    Gl(e, e.stateNode.containerInfo), We(e, mt, t.memoizedState.cache), La();
                    break;
                case 27:
                case 5:
                    ur(e);
                    break;
                case 4:
                    Gl(e, e.stateNode.containerInfo);
                    break;
                case 10:
                    We(e, e.type, e.memoizedProps.value);
                    break;
                case 31:
                    if (e.memoizedState !== null) return e.flags |= 128, Ar(e), null;
                    break;
                case 13:
                    var n = e.memoizedState;
                    if (n !== null) return n.dehydrated !== null ? (Ie(e), e.flags |= 128, null) : (a & e.child.childLanes) !== 0 ? Vh(t, e, a) : (Ie(e), t = Qe(t, e, a), t !== null ? t.sibling : null);
                    Ie(e);
                    break;
                case 19:
                    var i = (t.flags & 128) !== 0;
                    if (n = (a & e.childLanes) !== 0, n || (Ln(t, e, a, !1), n = (a & e.childLanes) !== 0), i) {
                        if (n) return jh(t, e, a);
                        e.flags |= 128
                    }
                    if (i = e.memoizedState, i !== null && (i.rendering = null, i.tail = null, i.lastEffect = null), P(ot, ot.current), n) break;
                    return null;
                case 22:
                    return e.lanes = 0, Yh(t, e, a, e.pendingProps);
                case 24:
                    We(e, mt, t.memoizedState.cache)
            }
            return Qe(t, e, a)
        }

        function Qh(t, e, a) {
            if (t !== null)
                if (t.memoizedProps !== e.pendingProps) pt = !0;
                else {
                    if (!Oo(t, a) && (e.flags & 128) === 0) return pt = !1, Hy(t, e, a);
                    pt = (t.flags & 131072) !== 0
                }
            else pt = !1, L && (e.flags & 1048576) !== 0 && Kd(e, wi, e.index);
            switch (e.lanes = 0, e.tag) {
                case 16:
                    t: {
                        var n = e.pendingProps;
                        if (t = Oa(e.elementType), e.type = t, typeof t == "function") oo(t) ? (n = ja(t, n), e.tag = 1, e = Af(null, e, t, n, a)) : (e.tag = 0, e = Rr(null, e, t, n, a));
                        else {
                            if (t != null) {
                                var i = t.$$typeof;
                                if (i === Fr) {
                                    e.tag = 11, e = Sf(null, e, t, n, a);
                                    break t
                                } else if (i === Pr) {
                                    e.tag = 14, e = Tf(null, e, t, n, a);
                                    break t
                                }
                            }
                            throw e = ir(t) || t, Error(T(306, e, ""))
                        }
                    }
                    return e;
                case 0:
                    return Rr(t, e, e.type, e.pendingProps, a);
                case 1:
                    return n = e.type, i = ja(n, e.pendingProps), Af(t, e, n, i, a);
                case 3:
                    t: {
                        if (Gl(e, e.stateNode.containerInfo), t === null) throw Error(T(387));n = e.pendingProps;
                        var l = e.memoizedState;i = l.element,
                        Er(t, e),
                        yi(e, n, null, a);
                        var u = e.memoizedState;
                        if (n = u.cache, We(e, mt, n), n !== l.cache && Sr(e, [mt], a, !0), pi(), n = u.element, l.isDehydrated)
                            if (l = {
                                    element: n,
                                    isDehydrated: !1,
                                    cache: u.cache
                                }, e.updateQueue.baseState = l, e.memoizedState = l, e.flags & 256) {
                                e = xf(t, e, n, a);
                                break t
                            } else if (n !== i) {
                            i = se(Error(T(424)), e), zi(i), e = xf(t, e, n, a);
                            break t
                        } else
                            for (t = e.stateNode.containerInfo, t.nodeType === 9 ? t = t.body : t = t.nodeName === "HTML" ? t.ownerDocument.body : t, I = ce(t.firstChild), At = e, L = !0, ra = null, re = !0, a = Id(e, null, n, a), e.child = a; a;) a.flags = a.flags & -3 | 4096, a = a.sibling;
                        else {
                            if (La(), n === i) {
                                e = Qe(t, e, a);
                                break t
                            }
                            Mt(t, e, n, a)
                        }
                        e = e.child
                    }
                    return e;
                case 26:
                    return Ul(t, e), t === null ? (a = Ff(e.type, null, e.pendingProps, null)) ? e.memoizedState = a : L || (a = e.type, t = e.pendingProps, n = ru(sa.current).createElement(a), n[kt] = e, n[Yt] = t, wt(n, a, t), bt(n), e.stateNode = n) : e.memoizedState = Ff(e.type, t.memoizedProps, e.pendingProps, t.memoizedState), null;
                case 27:
                    return ur(e), t === null && L && (n = e.stateNode = _m(e.type, e.pendingProps, sa.current), At = e, re = !0, i = I, Ta(e.type) ? (Zr = i, I = ce(n.firstChild)) : I = i), Mt(t, e, e.pendingProps.children, a), Ul(t, e), t === null && (e.flags |= 4194304), e.child;
                case 5:
                    return t === null && L && ((i = n = I) && (n = fv(n, e.type, e.pendingProps, re), n !== null ? (e.stateNode = n, At = e, I = ce(n.firstChild), re = !1, i = !0) : i = !1), i || va(e)), ur(e), i = e.type, l = e.pendingProps, u = t !== null ? t.memoizedProps : null, n = l.children, Vr(i, l) ? n = null : u !== null && Vr(i, u) && (e.flags |= 32), e.memoizedState !== null && (i = bo(t, e, zy, null, null, a), _i._currentValue = i), Ul(t, e), Mt(t, e, n, a), e.child;
                case 6:
                    return t === null && L && ((t = a = I) && (a = dv(a, e.pendingProps, re), a !== null ? (e.stateNode = a, At = e, I = null, t = !0) : t = !1), t || va(e)), null;
                case 13:
                    return Vh(t, e, a);
                case 4:
                    return Gl(e, e.stateNode.containerInfo), n = e.pendingProps, t === null ? e.child = Ya(e, null, n, a) : Mt(t, e, n, a), e.child;
                case 11:
                    return Sf(t, e, e.type, e.pendingProps, a);
                case 7:
                    return Mt(t, e, e.pendingProps, a), e.child;
                case 8:
                    return Mt(t, e, e.pendingProps.children, a), e.child;
                case 12:
                    return Mt(t, e, e.pendingProps.children, a), e.child;
                case 10:
                    return n = e.pendingProps, We(e, e.type, n.value), Mt(t, e, n.children, a), e.child;
                case 9:
                    return i = e.type._context, n = e.pendingProps.children, Ga(e), i = xt(i), n = n(i), e.flags |= 1, Mt(t, e, n, a), e.child;
                case 14:
                    return Tf(t, e, e.type, e.pendingProps, a);
                case 15:
                    return Gh(t, e, e.type, e.pendingProps, a);
                case 19:
                    return jh(t, e, a);
                case 31:
                    return Ny(t, e, a);
                case 22:
                    return Yh(t, e, a, e.pendingProps);
                case 24:
                    return Ga(e), n = xt(mt), t === null ? (i = mo(), i === null && (i = J, l = ho(), i.pooledCache = l, l.refCount++, l !== null && (i.pooledCacheLanes |= a), i = l), e.memoizedState = {
                        parent: n,
                        cache: i
                    }, yo(e), We(e, mt, i)) : ((t.lanes & a) !== 0 && (Er(t, e), yi(e, null, null, a), pi()), i = t.memoizedState, l = e.memoizedState, i.parent !== n ? (i = {
                        parent: n,
                        cache: n
                    }, e.memoizedState = i, e.lanes === 0 && (e.memoizedState = e.updateQueue.baseState = i), We(e, mt, n)) : (n = l.cache, We(e, mt, n), n !== i.cache && Sr(e, [mt], a, !0))), Mt(t, e, e.pendingProps.children, a), e.child;
                case 29:
                    throw e.pendingProps
            }
            throw Error(T(156, e.tag))
        }

        function Ce(t) {
            t.flags |= 4
        }

        function js(t, e, a, n, i) {
            if ((e = (t.mode & 32) !== 0) && (e = !1), e) {
                if (t.flags |= 16777216, (i & 335544128) === i)
                    if (t.stateNode.complete) t.flags |= 8192;
                    else if (mm()) t.flags |= 8192;
                else throw Ha = Jl, po
            } else t.flags &= -16777217
        }

        function zf(t, e) {
            if (e.type !== "stylesheet" || (e.state.loading & 4) !== 0) t.flags &= -16777217;
            else if (t.flags |= 16777216, !Hm(e))
                if (mm()) t.flags |= 8192;
                else throw Ha = Jl, po
        }

        function vl(t, e) {
            e !== null && (t.flags |= 4), t.flags & 16384 && (e = t.tag !== 22 ? pd() : 536870912, t.lanes |= e, On |= e)
        }

        function ei(t, e) {
            if (!L) switch (t.tailMode) {
                case "hidden":
                    e = t.tail;
                    for (var a = null; e !== null;) e.alternate !== null && (a = e), e = e.sibling;
                    a === null ? t.tail = null : a.sibling = null;
                    break;
                case "collapsed":
                    a = t.tail;
                    for (var n = null; a !== null;) a.alternate !== null && (n = a), a = a.sibling;
                    n === null ? e || t.tail === null ? t.tail = null : t.tail.sibling = null : n.sibling = null
            }
        }

        function W(t) {
            var e = t.alternate !== null && t.alternate.child === t.child,
                a = 0,
                n = 0;
            if (e)
                for (var i = t.child; i !== null;) a |= i.lanes | i.childLanes, n |= i.subtreeFlags & 65011712, n |= i.flags & 65011712, i.return = t, i = i.sibling;
            else
                for (i = t.child; i !== null;) a |= i.lanes | i.childLanes, n |= i.subtreeFlags, n |= i.flags, i.return = t, i = i.sibling;
            return t.subtreeFlags |= n, t.childLanes = a, e
        }

        function qy(t, e, a) {
            var n = e.pendingProps;
            switch (fo(e), e.tag) {
                case 16:
                case 15:
                case 0:
                case 11:
                case 7:
                case 8:
                case 12:
                case 9:
                case 14:
                    return W(e), null;
                case 1:
                    return W(e), null;
                case 3:
                    return a = e.stateNode, n = null, t !== null && (n = t.memoizedState.cache), e.memoizedState.cache !== n && (e.flags |= 2048), Le(mt), xn(), a.pendingContext && (a.context = a.pendingContext, a.pendingContext = null), (t === null || t.child === null) && (an(e) ? Ce(e) : t === null || t.memoizedState.isDehydrated && (e.flags & 256) === 0 || (e.flags |= 1024, _s())), W(e), null;
                case 26:
                    var i = e.type,
                        l = e.memoizedState;
                    return t === null ? (Ce(e), l !== null ? (W(e), zf(e, l)) : (W(e), js(e, i, null, n, a))) : l ? l !== t.memoizedState ? (Ce(e), W(e), zf(e, l)) : (W(e), e.flags &= -16777217) : (t = t.memoizedProps, t !== n && Ce(e), W(e), js(e, i, t, n, a)), null;
                case 27:
                    if (Yl(e), a = sa.current, i = e.type, t !== null && e.stateNode != null) t.memoizedProps !== n && Ce(e);
                    else {
                        if (!n) {
                            if (e.stateNode === null) throw Error(T(166));
                            return W(e), null
                        }
                        t = Ee.current, an(e) ? af(e, t) : (t = _m(i, n, a), e.stateNode = t, Ce(e))
                    }
                    return W(e), null;
                case 5:
                    if (Yl(e), i = e.type, t !== null && e.stateNode != null) t.memoizedProps !== n && Ce(e);
                    else {
                        if (!n) {
                            if (e.stateNode === null) throw Error(T(166));
                            return W(e), null
                        }
                        if (l = Ee.current, an(e)) af(e, l);
                        else {
                            var u = ru(sa.current);
                            switch (l) {
                                case 1:
                                    l = u.createElementNS("http://www.w3.org/2000/svg", i);
                                    break;
                                case 2:
                                    l = u.createElementNS("http://www.w3.org/1998/Math/MathML", i);
                                    break;
                                default:
                                    switch (i) {
                                        case "svg":
                                            l = u.createElementNS("http://www.w3.org/2000/svg", i);
                                            break;
                                        case "math":
                                            l = u.createElementNS("http://www.w3.org/1998/Math/MathML", i);
                                            break;
                                        case "script":
                                            l = u.createElement("div"), l.innerHTML = "<script><\/script>", l = l.removeChild(l.firstChild);
                                            break;
                                        case "select":
                                            l = typeof n.is == "string" ? u.createElement("select", {
                                                is: n.is
                                            }) : u.createElement("select"), n.multiple ? l.multiple = !0 : n.size && (l.size = n.size);
                                            break;
                                        default:
                                            l = typeof n.is == "string" ? u.createElement(i, {
                                                is: n.is
                                            }) : u.createElement(i)
                                    }
                            }
                            l[kt] = e, l[Yt] = n;
                            t: for (u = e.child; u !== null;) {
                                if (u.tag === 5 || u.tag === 6) l.appendChild(u.stateNode);
                                else if (u.tag !== 4 && u.tag !== 27 && u.child !== null) {
                                    u.child.return = u, u = u.child;
                                    continue
                                }
                                if (u === e) break t;
                                for (; u.sibling === null;) {
                                    if (u.return === null || u.return === e) break t;
                                    u = u.return
                                }
                                u.sibling.return = u.return, u = u.sibling
                            }
                            e.stateNode = l;
                            t: switch (wt(l, i, n), i) {
                                case "button":
                                case "input":
                                case "select":
                                case "textarea":
                                    n = !!n.autoFocus;
                                    break t;
                                case "img":
                                    n = !0;
                                    break t;
                                default:
                                    n = !1
                            }
                            n && Ce(e)
                        }
                    }
                    return W(e), js(e, e.type, t === null ? null : t.memoizedProps, e.pendingProps, a), null;
                case 6:
                    if (t && e.stateNode != null) t.memoizedProps !== n && Ce(e);
                    else {
                        if (typeof n != "string" && e.stateNode === null) throw Error(T(166));
                        if (t = sa.current, an(e)) {
                            if (t = e.stateNode, a = e.memoizedProps, n = null, i = At, i !== null) switch (i.tag) {
                                case 27:
                                case 5:
                                    n = i.memoizedProps
                            }
                            t[kt] = e, t = !!(t.nodeValue === a || n !== null && n.suppressHydrationWarning === !0 || Dm(t.nodeValue, a)), t || va(e, !0)
                        } else t = ru(t).createTextNode(n), t[kt] = e, e.stateNode = t
                    }
                    return W(e), null;
                case 31:
                    if (a = e.memoizedState, t === null || t.memoizedState !== null) {
                        if (n = an(e), a !== null) {
                            if (t === null) {
                                if (!n) throw Error(T(318));
                                if (t = e.memoizedState, t = t !== null ? t.dehydrated : null, !t) throw Error(T(557));
                                t[kt] = e
                            } else La(), (e.flags & 128) === 0 && (e.memoizedState = null), e.flags |= 4;
                            W(e), t = !1
                        } else a = _s(), t !== null && t.memoizedState !== null && (t.memoizedState.hydrationErrors = a), t = !0;
                        if (!t) return e.flags & 256 ? (Qt(e), e) : (Qt(e), null);
                        if ((e.flags & 128) !== 0) throw Error(T(558))
                    }
                    return W(e), null;
                case 13:
                    if (n = e.memoizedState, t === null || t.memoizedState !== null && t.memoizedState.dehydrated !== null) {
                        if (i = an(e), n !== null && n.dehydrated !== null) {
                            if (t === null) {
                                if (!i) throw Error(T(318));
                                if (i = e.memoizedState, i = i !== null ? i.dehydrated : null, !i) throw Error(T(317));
                                i[kt] = e
                            } else La(), (e.flags & 128) === 0 && (e.memoizedState = null), e.flags |= 4;
                            W(e), i = !1
                        } else i = _s(), t !== null && t.memoizedState !== null && (t.memoizedState.hydrationErrors = i), i = !0;
                        if (!i) return e.flags & 256 ? (Qt(e), e) : (Qt(e), null)
                    }
                    return Qt(e), (e.flags & 128) !== 0 ? (e.lanes = a, e) : (a = n !== null, t = t !== null && t.memoizedState !== null, a && (n = e.child, i = null, n.alternate !== null && n.alternate.memoizedState !== null && n.alternate.memoizedState.cachePool !== null && (i = n.alternate.memoizedState.cachePool.pool), l = null, n.memoizedState !== null && n.memoizedState.cachePool !== null && (l = n.memoizedState.cachePool.pool), l !== i && (n.flags |= 2048)), a !== t && a && (e.child.flags |= 8192), vl(e, e.updateQueue), W(e), null);
                case 4:
                    return xn(), t === null && Lo(e.stateNode.containerInfo), W(e), null;
                case 10:
                    return Le(e.type), W(e), null;
                case 19:
                    if (St(ot), n = e.memoizedState, n === null) return W(e), null;
                    if (i = (e.flags & 128) !== 0, l = n.rendering, l === null)
                        if (i) ei(n, !1);
                        else {
                            if (st !== 0 || t !== null && (t.flags & 128) !== 0)
                                for (t = e.child; t !== null;) {
                                    if (l = Pl(t), l !== null) {
                                        for (e.flags |= 128, ei(n, !1), t = l.updateQueue, e.updateQueue = t, vl(e, t), e.subtreeFlags = 0, t = a, a = e.child; a !== null;) Xd(a, t), a = a.sibling;
                                        return P(ot, ot.current & 1 | 2), L && Ue(e, n.treeForkCount), e.child
                                    }
                                    t = t.sibling
                                }
                            n.tail !== null && Kt() > au && (e.flags |= 128, i = !0, ei(n, !1), e.lanes = 4194304)
                        }
                    else {
                        if (!i)
                            if (t = Pl(l), t !== null) {
                                if (e.flags |= 128, i = !0, t = t.updateQueue, e.updateQueue = t, vl(e, t), ei(n, !0), n.tail === null && n.tailMode === "hidden" && !l.alternate && !L) return W(e), null
                            } else 2 * Kt() - n.renderingStartTime > au && a !== 536870912 && (e.flags |= 128, i = !0, ei(n, !1), e.lanes = 4194304);
                        n.isBackwards ? (l.sibling = e.child, e.child = l) : (t = n.last, t !== null ? t.sibling = l : e.child = l, n.last = l)
                    }
                    return n.tail !== null ? (t = n.tail, n.rendering = t, n.tail = t.sibling, n.renderingStartTime = Kt(), t.sibling = null, a = ot.current, P(ot, i ? a & 1 | 2 : a & 1), L && Ue(e, n.treeForkCount), t) : (W(e), null);
                case 22:
                case 23:
                    return Qt(e), vo(), n = e.memoizedState !== null, t !== null ? t.memoizedState !== null !== n && (e.flags |= 8192) : n && (e.flags |= 8192), n ? (a & 536870912) !== 0 && (e.flags & 128) === 0 && (W(e), e.subtreeFlags & 6 && (e.flags |= 8192)) : W(e), a = e.updateQueue, a !== null && vl(e, a.retryQueue), a = null, t !== null && t.memoizedState !== null && t.memoizedState.cachePool !== null && (a = t.memoizedState.cachePool.pool), n = null, e.memoizedState !== null && e.memoizedState.cachePool !== null && (n = e.memoizedState.cachePool.pool), n !== a && (e.flags |= 2048), t !== null && St(Na), null;
                case 24:
                    return a = null, t !== null && (a = t.memoizedState.cache), e.memoizedState.cache !== a && (e.flags |= 2048), Le(mt), W(e), null;
                case 25:
                    return null;
                case 30:
                    return null
            }
            throw Error(T(156, e.tag))
        }

        function Ly(t, e) {
            switch (fo(e), e.tag) {
                case 1:
                    return t = e.flags, t & 65536 ? (e.flags = t & -65537 | 128, e) : null;
                case 3:
                    return Le(mt), xn(), t = e.flags, (t & 65536) !== 0 && (t & 128) === 0 ? (e.flags = t & -65537 | 128, e) : null;
                case 26:
                case 27:
                case 5:
                    return Yl(e), null;
                case 31:
                    if (e.memoizedState !== null) {
                        if (Qt(e), e.alternate === null) throw Error(T(340));
                        La()
                    }
                    return t = e.flags, t & 65536 ? (e.flags = t & -65537 | 128, e) : null;
                case 13:
                    if (Qt(e), t = e.memoizedState, t !== null && t.dehydrated !== null) {
                        if (e.alternate === null) throw Error(T(340));
                        La()
                    }
                    return t = e.flags, t & 65536 ? (e.flags = t & -65537 | 128, e) : null;
                case 19:
                    return St(ot), null;
                case 4:
                    return xn(), null;
                case 10:
                    return Le(e.type), null;
                case 22:
                case 23:
                    return Qt(e), vo(), t !== null && St(Na), t = e.flags, t & 65536 ? (e.flags = t & -65537 | 128, e) : null;
                case 24:
                    return Le(mt), null;
                case 25:
                    return null;
                default:
                    return null
            }
        }

        function Xh(t, e) {
            switch (fo(e), e.tag) {
                case 3:
                    Le(mt), xn();
                    break;
                case 26:
                case 27:
                case 5:
                    Yl(e);
                    break;
                case 4:
                    xn();
                    break;
                case 31:
                    e.memoizedState !== null && Qt(e);
                    break;
                case 13:
                    Qt(e);
                    break;
                case 19:
                    St(ot);
                    break;
                case 10:
                    Le(e.type);
                    break;
                case 22:
                case 23:
                    Qt(e), vo(), t !== null && St(Na);
                    break;
                case 24:
                    Le(mt)
            }
        }

        function Xi(t, e) {
            try {
                var a = e.updateQueue,
                    n = a !== null ? a.lastEffect : null;
                if (n !== null) {
                    var i = n.next;
                    a = i;
                    do {
                        if ((a.tag & t) === t) {
                            n = void 0;
                            var l = a.create,
                                u = a.inst;
                            n = l(), u.destroy = n
                        }
                        a = a.next
                    } while (a !== i)
                }
            } catch (s) {
                j(e, e.return, s)
            }
        }

        function ga(t, e, a) {
            try {
                var n = e.updateQueue,
                    i = n !== null ? n.lastEffect : null;
                if (i !== null) {
                    var l = i.next;
                    n = l;
                    do {
                        if ((n.tag & t) === t) {
                            var u = n.inst,
                                s = u.destroy;
                            if (s !== void 0) {
                                u.destroy = void 0, i = e;
                                var r = a,
                                    o = s;
                                try {
                                    o()
                                } catch (d) {
                                    j(i, r, d)
                                }
                            }
                        }
                        n = n.next
                    } while (n !== l)
                }
            } catch (d) {
                j(e, e.return, d)
            }
        }

        function Zh(t) {
            var e = t.updateQueue;
            if (e !== null) {
                var a = t.stateNode;
                try {
                    eh(e, a)
                } catch (n) {
                    j(t, t.return, n)
                }
            }
        }

        function Kh(t, e, a) {
            a.props = ja(t.type, t.memoizedProps), a.state = t.memoizedState;
            try {
                a.componentWillUnmount()
            } catch (n) {
                j(t, e, n)
            }
        }

        function gi(t, e) {
            try {
                var a = t.ref;
                if (a !== null) {
                    switch (t.tag) {
                        case 26:
                        case 27:
                        case 5:
                            var n = t.stateNode;
                            break;
                        case 30:
                            n = t.stateNode;
                            break;
                        default:
                            n = t.stateNode
                    }
                    typeof a == "function" ? t.refCleanup = a(n) : a.current = n
                }
            } catch (i) {
                j(t, e, i)
            }
        }

        function Te(t, e) {
            var a = t.ref,
                n = t.refCleanup;
            if (a !== null)
                if (typeof n == "function") try {
                    n()
                } catch (i) {
                    j(t, e, i)
                } finally {
                    t.refCleanup = null, t = t.alternate, t != null && (t.refCleanup = null)
                } else if (typeof a == "function") try {
                    a(null)
                } catch (i) {
                    j(t, e, i)
                } else a.current = null
        }

        function Jh(t) {
            var e = t.type,
                a = t.memoizedProps,
                n = t.stateNode;
            try {
                t: switch (e) {
                    case "button":
                    case "input":
                    case "select":
                    case "textarea":
                        a.autoFocus && n.focus();
                        break t;
                    case "img":
                        a.src ? n.src = a.src : a.srcSet && (n.srcset = a.srcSet)
                }
            }
            catch (i) {
                j(t, t.return, i)
            }
        }

        function Qs(t, e, a) {
            try {
                var n = t.stateNode;
                lv(n, t.type, a, e), n[Yt] = e
            } catch (i) {
                j(t, t.return, i)
            }
        }

        function Fh(t) {
            return t.tag === 5 || t.tag === 3 || t.tag === 26 || t.tag === 27 && Ta(t.type) || t.tag === 4
        }

        function Xs(t) {
            t: for (;;) {
                for (; t.sibling === null;) {
                    if (t.return === null || Fh(t.return)) return null;
                    t = t.return
                }
                for (t.sibling.return = t.return, t = t.sibling; t.tag !== 5 && t.tag !== 6 && t.tag !== 18;) {
                    if (t.tag === 27 && Ta(t.type) || t.flags & 2 || t.child === null || t.tag === 4) continue t;
                    t.child.return = t, t = t.child
                }
                if (!(t.flags & 2)) return t.stateNode
            }
        }

        function Ur(t, e, a) {
            var n = t.tag;
            if (n === 5 || n === 6) t = t.stateNode, e ? (a.nodeType === 9 ? a.body : a.nodeName === "HTML" ? a.ownerDocument.body : a).insertBefore(t, e) : (e = a.nodeType === 9 ? a.body : a.nodeName === "HTML" ? a.ownerDocument.body : a, e.appendChild(t), a = a._reactRootContainer, a != null || e.onclick !== null || (e.onclick = Ne));
            else if (n !== 4 && (n === 27 && Ta(t.type) && (a = t.stateNode, e = null), t = t.child, t !== null))
                for (Ur(t, e, a), t = t.sibling; t !== null;) Ur(t, e, a), t = t.sibling
        }

        function eu(t, e, a) {
            var n = t.tag;
            if (n === 5 || n === 6) t = t.stateNode, e ? a.insertBefore(t, e) : a.appendChild(t);
            else if (n !== 4 && (n === 27 && Ta(t.type) && (a = t.stateNode), t = t.child, t !== null))
                for (eu(t, e, a), t = t.sibling; t !== null;) eu(t, e, a), t = t.sibling
        }

        function Ph(t) {
            var e = t.stateNode,
                a = t.memoizedProps;
            try {
                for (var n = t.type, i = e.attributes; i.length;) e.removeAttributeNode(i[0]);
                wt(e, n, a), e[kt] = t, e[Yt] = a
            } catch (l) {
                j(t, t.return, l)
            }
        }
        var _e = !1,
            ht = !1,
            Zs = !1,
            Cf = typeof WeakSet == "function" ? WeakSet : Set,
            gt = null;

        function Gy(t, e) {
            if (t = t.containerInfo, Gr = du, t = Hd(t), uo(t)) {
                if ("selectionStart" in t) var a = {
                    start: t.selectionStart,
                    end: t.selectionEnd
                };
                else t: {
                    a = (a = t.ownerDocument) && a.defaultView || window;
                    var n = a.getSelection && a.getSelection();
                    if (n && n.rangeCount !== 0) {
                        a = n.anchorNode;
                        var i = n.anchorOffset,
                            l = n.focusNode;
                        n = n.focusOffset;
                        try {
                            a.nodeType, l.nodeType
                        } catch {
                            a = null;
                            break t
                        }
                        var u = 0,
                            s = -1,
                            r = -1,
                            o = 0,
                            d = 0,
                            h = t,
                            c = null;
                        e: for (;;) {
                            for (var p; h !== a || i !== 0 && h.nodeType !== 3 || (s = u + i), h !== l || n !== 0 && h.nodeType !== 3 || (r = u + n), h.nodeType === 3 && (u += h.nodeValue.length), (p = h.firstChild) !== null;) c = h, h = p;
                            for (;;) {
                                if (h === t) break e;
                                if (c === a && ++o === i && (s = u), c === l && ++d === n && (r = u), (p = h.nextSibling) !== null) break;
                                h = c, c = h.parentNode
                            }
                            h = p
                        }
                        a = s === -1 || r === -1 ? null : {
                            start: s,
                            end: r
                        }
                    } else a = null
                }
                a = a || {
                    start: 0,
                    end: 0
                }
            } else a = null;
            for (Yr = {
                    focusedElem: t,
                    selectionRange: a
                }, du = !1, gt = e; gt !== null;)
                if (e = gt, t = e.child, (e.subtreeFlags & 1028) !== 0 && t !== null) t.return = e, gt = t;
                else
                    for (; gt !== null;) {
                        switch (e = gt, l = e.alternate, t = e.flags, e.tag) {
                            case 0:
                                if ((t & 4) !== 0 && (t = e.updateQueue, t = t !== null ? t.events : null, t !== null))
                                    for (a = 0; a < t.length; a++) i = t[a], i.ref.impl = i.nextImpl;
                                break;
                            case 11:
                            case 15:
                                break;
                            case 1:
                                if ((t & 1024) !== 0 && l !== null) {
                                    t = void 0, a = e, i = l.memoizedProps, l = l.memoizedState, n = a.stateNode;
                                    try {
                                        var b = ja(a.type, i);
                                        t = n.getSnapshotBeforeUpdate(b, l), n.__reactInternalSnapshotBeforeUpdate = t
                                    } catch (g) {
                                        j(a, a.return, g)
                                    }
                                }
                                break;
                            case 3:
                                if ((t & 1024) !== 0) {
                                    if (t = e.stateNode.containerInfo, a = t.nodeType, a === 9) jr(t);
                                    else if (a === 1) switch (t.nodeName) {
                                        case "HEAD":
                                        case "HTML":
                                        case "BODY":
                                            jr(t);
                                            break;
                                        default:
                                            t.textContent = ""
                                    }
                                }
                                break;
                            case 5:
                            case 26:
                            case 27:
                            case 6:
                            case 4:
                            case 17:
                                break;
                            default:
                                if ((t & 1024) !== 0) throw Error(T(163))
                        }
                        if (t = e.sibling, t !== null) {
                            t.return = e.return, gt = t;
                            break
                        }
                        gt = e.return
                    }
        }

        function $h(t, e, a) {
            var n = a.flags;
            switch (a.tag) {
                case 0:
                case 11:
                case 15:
                    Re(t, a), n & 4 && Xi(5, a);
                    break;
                case 1:
                    if (Re(t, a), n & 4)
                        if (t = a.stateNode, e === null) try {
                            t.componentDidMount()
                        } catch (u) {
                            j(a, a.return, u)
                        } else {
                            var i = ja(a.type, e.memoizedProps);
                            e = e.memoizedState;
                            try {
                                t.componentDidUpdate(i, e, t.__reactInternalSnapshotBeforeUpdate)
                            } catch (u) {
                                j(a, a.return, u)
                            }
                        }
                    n & 64 && Zh(a), n & 512 && gi(a, a.return);
                    break;
                case 3:
                    if (Re(t, a), n & 64 && (t = a.updateQueue, t !== null)) {
                        if (e = null, a.child !== null) switch (a.child.tag) {
                            case 27:
                            case 5:
                                e = a.child.stateNode;
                                break;
                            case 1:
                                e = a.child.stateNode
                        }
                        try {
                            eh(t, e)
                        } catch (u) {
                            j(a, a.return, u)
                        }
                    }
                    break;
                case 27:
                    e === null && n & 4 && Ph(a);
                case 26:
                case 5:
                    Re(t, a), e === null && n & 4 && Jh(a), n & 512 && gi(a, a.return);
                    break;
                case 12:
                    Re(t, a);
                    break;
                case 31:
                    Re(t, a), n & 4 && tm(t, a);
                    break;
                case 13:
                    Re(t, a), n & 4 && em(t, a), n & 64 && (t = a.memoizedState, t !== null && (t = t.dehydrated, t !== null && (a = Fy.bind(null, a), hv(t, a))));
                    break;
                case 22:
                    if (n = a.memoizedState !== null || _e, !n) {
                        e = e !== null && e.memoizedState !== null || ht, i = _e;
                        var l = ht;
                        _e = n, (ht = e) && !l ? Oe(t, a, (a.subtreeFlags & 8772) !== 0) : Re(t, a), _e = i, ht = l
                    }
                    break;
                case 30:
                    break;
                default:
                    Re(t, a)
            }
        }

        function Wh(t) {
            var e = t.alternate;
            e !== null && (t.alternate = null, Wh(e)), t.child = null, t.deletions = null, t.sibling = null, t.tag === 5 && (e = t.stateNode, e !== null && to(e)), t.stateNode = null, t.return = null, t.dependencies = null, t.memoizedProps = null, t.memoizedState = null, t.pendingProps = null, t.stateNode = null, t.updateQueue = null
        }
        var nt = null,
            qt = !1;

        function De(t, e, a) {
            for (a = a.child; a !== null;) Ih(t, e, a), a = a.sibling
        }

        function Ih(t, e, a) {
            if (Jt && typeof Jt.onCommitFiberUnmount == "function") try {
                Jt.onCommitFiberUnmount(qi, a)
            } catch {}
            switch (a.tag) {
                case 26:
                    ht || Te(a, e), De(t, e, a), a.memoizedState ? a.memoizedState.count-- : a.stateNode && (a = a.stateNode, a.parentNode.removeChild(a));
                    break;
                case 27:
                    ht || Te(a, e);
                    var n = nt,
                        i = qt;
                    Ta(a.type) && (nt = a.stateNode, qt = !1), De(t, e, a), Ei(a.stateNode), nt = n, qt = i;
                    break;
                case 5:
                    ht || Te(a, e);
                case 6:
                    if (n = nt, i = qt, nt = null, De(t, e, a), nt = n, qt = i, nt !== null)
                        if (qt) try {
                            (nt.nodeType === 9 ? nt.body : nt.nodeName === "HTML" ? nt.ownerDocument.body : nt).removeChild(a.stateNode)
                        } catch (l) {
                            j(a, e, l)
                        } else try {
                            nt.removeChild(a.stateNode)
                        } catch (l) {
                            j(a, e, l)
                        }
                    break;
                case 18:
                    nt !== null && (qt ? (t = nt, Qf(t.nodeType === 9 ? t.body : t.nodeName === "HTML" ? t.ownerDocument.body : t, a.stateNode), Nn(t)) : Qf(nt, a.stateNode));
                    break;
                case 4:
                    n = nt, i = qt, nt = a.stateNode.containerInfo, qt = !0, De(t, e, a), nt = n, qt = i;
                    break;
                case 0:
                case 11:
                case 14:
                case 15:
                    ga(2, a, e), ht || ga(4, a, e), De(t, e, a);
                    break;
                case 1:
                    ht || (Te(a, e), n = a.stateNode, typeof n.componentWillUnmount == "function" && Kh(a, e, n)), De(t, e, a);
                    break;
                case 21:
                    De(t, e, a);
                    break;
                case 22:
                    ht = (n = ht) || a.memoizedState !== null, De(t, e, a), ht = n;
                    break;
                default:
                    De(t, e, a)
            }
        }

        function tm(t, e) {
            if (e.memoizedState === null && (t = e.alternate, t !== null && (t = t.memoizedState, t !== null))) {
                t = t.dehydrated;
                try {
                    Nn(t)
                } catch (a) {
                    j(e, e.return, a)
                }
            }
        }

        function em(t, e) {
            if (e.memoizedState === null && (t = e.alternate, t !== null && (t = t.memoizedState, t !== null && (t = t.dehydrated, t !== null)))) try {
                Nn(t)
            } catch (a) {
                j(e, e.return, a)
            }
        }

        function Yy(t) {
            switch (t.tag) {
                case 31:
                case 13:
                case 19:
                    var e = t.stateNode;
                    return e === null && (e = t.stateNode = new Cf), e;
                case 22:
                    return t = t.stateNode, e = t._retryCache, e === null && (e = t._retryCache = new Cf), e;
                default:
                    throw Error(T(435, t.tag))
            }
        }

        function gl(t, e) {
            var a = Yy(t);
            e.forEach(function(n) {
                if (!a.has(n)) {
                    a.add(n);
                    var i = Py.bind(null, t, n);
                    n.then(i, i)
                }
            })
        }

        function Nt(t, e) {
            var a = e.deletions;
            if (a !== null)
                for (var n = 0; n < a.length; n++) {
                    var i = a[n],
                        l = t,
                        u = e,
                        s = u;
                    t: for (; s !== null;) {
                        switch (s.tag) {
                            case 27:
                                if (Ta(s.type)) {
                                    nt = s.stateNode, qt = !1;
                                    break t
                                }
                                break;
                            case 5:
                                nt = s.stateNode, qt = !1;
                                break t;
                            case 3:
                            case 4:
                                nt = s.stateNode.containerInfo, qt = !0;
                                break t
                        }
                        s = s.return
                    }
                    if (nt === null) throw Error(T(160));
                    Ih(l, u, i), nt = null, qt = !1, l = i.alternate, l !== null && (l.return = null), i.return = null
                }
            if (e.subtreeFlags & 13886)
                for (e = e.child; e !== null;) am(e, t), e = e.sibling
        }
        var pe = null;

        function am(t, e) {
            var a = t.alternate,
                n = t.flags;
            switch (t.tag) {
                case 0:
                case 11:
                case 14:
                case 15:
                    Nt(e, t), Ht(t), n & 4 && (ga(3, t, t.return), Xi(3, t), ga(5, t, t.return));
                    break;
                case 1:
                    Nt(e, t), Ht(t), n & 512 && (ht || a === null || Te(a, a.return)), n & 64 && _e && (t = t.updateQueue, t !== null && (n = t.callbacks, n !== null && (a = t.shared.hiddenCallbacks, t.shared.hiddenCallbacks = a === null ? n : a.concat(n))));
                    break;
                case 26:
                    var i = pe;
                    if (Nt(e, t), Ht(t), n & 512 && (ht || a === null || Te(a, a.return)), n & 4) {
                        var l = a !== null ? a.memoizedState : null;
                        if (n = t.memoizedState, a === null)
                            if (n === null)
                                if (t.stateNode === null) {
                                    t: {
                                        n = t.type,
                                        a = t.memoizedProps,
                                        i = i.ownerDocument || i;e: switch (n) {
                                            case "title":
                                                l = i.getElementsByTagName("title")[0], (!l || l[Yi] || l[kt] || l.namespaceURI === "http://www.w3.org/2000/svg" || l.hasAttribute("itemprop")) && (l = i.createElement(n), i.head.insertBefore(l, i.querySelector("head > title"))), wt(l, n, a), l[kt] = t, bt(l), n = l;
                                                break t;
                                            case "link":
                                                var u = $f("link", "href", i).get(n + (a.href || ""));
                                                if (u) {
                                                    for (var s = 0; s < u.length; s++)
                                                        if (l = u[s], l.getAttribute("href") === (a.href == null || a.href === "" ? null : a.href) && l.getAttribute("rel") === (a.rel == null ? null : a.rel) && l.getAttribute("title") === (a.title == null ? null : a.title) && l.getAttribute("crossorigin") === (a.crossOrigin == null ? null : a.crossOrigin)) {
                                                            u.splice(s, 1);
                                                            break e
                                                        }
                                                }
                                                l = i.createElement(n), wt(l, n, a), i.head.appendChild(l);
                                                break;
                                            case "meta":
                                                if (u = $f("meta", "content", i).get(n + (a.content || ""))) {
                                                    for (s = 0; s < u.length; s++)
                                                        if (l = u[s], l.getAttribute("content") === (a.content == null ? null : "" + a.content) && l.getAttribute("name") === (a.name == null ? null : a.name) && l.getAttribute("property") === (a.property == null ? null : a.property) && l.getAttribute("http-equiv") === (a.httpEquiv == null ? null : a.httpEquiv) && l.getAttribute("charset") === (a.charSet == null ? null : a.charSet)) {
                                                            u.splice(s, 1);
                                                            break e
                                                        }
                                                }
                                                l = i.createElement(n), wt(l, n, a), i.head.appendChild(l);
                                                break;
                                            default:
                                                throw Error(T(468, n))
                                        }
                                        l[kt] = t,
                                        bt(l),
                                        n = l
                                    }
                                    t.stateNode = n
                                }
                        else Wf(i, t.type, t.stateNode);
                        else t.stateNode = Pf(i, n, t.memoizedProps);
                        else l !== n ? (l === null ? a.stateNode !== null && (a = a.stateNode, a.parentNode.removeChild(a)) : l.count--, n === null ? Wf(i, t.type, t.stateNode) : Pf(i, n, t.memoizedProps)) : n === null && t.stateNode !== null && Qs(t, t.memoizedProps, a.memoizedProps)
                    }
                    break;
                case 27:
                    Nt(e, t), Ht(t), n & 512 && (ht || a === null || Te(a, a.return)), a !== null && n & 4 && Qs(t, t.memoizedProps, a.memoizedProps);
                    break;
                case 5:
                    if (Nt(e, t), Ht(t), n & 512 && (ht || a === null || Te(a, a.return)), t.flags & 32) {
                        i = t.stateNode;
                        try {
                            zn(i, "")
                        } catch (b) {
                            j(t, t.return, b)
                        }
                    }
                    n & 4 && t.stateNode != null && (i = t.memoizedProps, Qs(t, i, a !== null ? a.memoizedProps : i)), n & 1024 && (Zs = !0);
                    break;
                case 6:
                    if (Nt(e, t), Ht(t), n & 4) {
                        if (t.stateNode === null) throw Error(T(162));
                        n = t.memoizedProps, a = t.stateNode;
                        try {
                            a.nodeValue = n
                        } catch (b) {
                            j(t, t.return, b)
                        }
                    }
                    break;
                case 3:
                    if (Nl = null, i = pe, pe = ou(e.containerInfo), Nt(e, t), pe = i, Ht(t), n & 4 && a !== null && a.memoizedState.isDehydrated) try {
                        Nn(e.containerInfo)
                    } catch (b) {
                        j(t, t.return, b)
                    }
                    Zs && (Zs = !1, nm(t));
                    break;
                case 4:
                    n = pe, pe = ou(t.stateNode.containerInfo), Nt(e, t), Ht(t), pe = n;
                    break;
                case 12:
                    Nt(e, t), Ht(t);
                    break;
                case 31:
                    Nt(e, t), Ht(t), n & 4 && (n = t.updateQueue, n !== null && (t.updateQueue = null, gl(t, n)));
                    break;
                case 13:
                    Nt(e, t), Ht(t), t.child.flags & 8192 && t.memoizedState !== null != (a !== null && a.memoizedState !== null) && (Au = Kt()), n & 4 && (n = t.updateQueue, n !== null && (t.updateQueue = null, gl(t, n)));
                    break;
                case 22:
                    i = t.memoizedState !== null;
                    var r = a !== null && a.memoizedState !== null,
                        o = _e,
                        d = ht;
                    if (_e = o || i, ht = d || r, Nt(e, t), ht = d, _e = o, Ht(t), n & 8192) t: for (e = t.stateNode, e._visibility = i ? e._visibility & -2 : e._visibility | 1, i && (a === null || r || _e || ht || Ua(t)), a = null, e = t;;) {
                        if (e.tag === 5 || e.tag === 26) {
                            if (a === null) {
                                r = a = e;
                                try {
                                    if (l = r.stateNode, i) u = l.style, typeof u.setProperty == "function" ? u.setProperty("display", "none", "important") : u.display = "none";
                                    else {
                                        s = r.stateNode;
                                        var h = r.memoizedProps.style,
                                            c = h != null && h.hasOwnProperty("display") ? h.display : null;
                                        s.style.display = c == null || typeof c == "boolean" ? "" : ("" + c).trim()
                                    }
                                } catch (b) {
                                    j(r, r.return, b)
                                }
                            }
                        } else if (e.tag === 6) {
                            if (a === null) {
                                r = e;
                                try {
                                    r.stateNode.nodeValue = i ? "" : r.memoizedProps
                                } catch (b) {
                                    j(r, r.return, b)
                                }
                            }
                        } else if (e.tag === 18) {
                            if (a === null) {
                                r = e;
                                try {
                                    var p = r.stateNode;
                                    i ? Xf(p, !0) : Xf(r.stateNode, !1)
                                } catch (b) {
                                    j(r, r.return, b)
                                }
                            }
                        } else if ((e.tag !== 22 && e.tag !== 23 || e.memoizedState === null || e === t) && e.child !== null) {
                            e.child.return = e, e = e.child;
                            continue
                        }
                        if (e === t) break t;
                        for (; e.sibling === null;) {
                            if (e.return === null || e.return === t) break t;
                            a === e && (a = null), e = e.return
                        }
                        a === e && (a = null), e.sibling.return = e.return, e = e.sibling
                    }
                    n & 4 && (n = t.updateQueue, n !== null && (a = n.retryQueue, a !== null && (n.retryQueue = null, gl(t, a))));
                    break;
                case 19:
                    Nt(e, t), Ht(t), n & 4 && (n = t.updateQueue, n !== null && (t.updateQueue = null, gl(t, n)));
                    break;
                case 30:
                    break;
                case 21:
                    break;
                default:
                    Nt(e, t), Ht(t)
            }
        }

        function Ht(t) {
            var e = t.flags;
            if (e & 2) {
                try {
                    for (var a, n = t.return; n !== null;) {
                        if (Fh(n)) {
                            a = n;
                            break
                        }
                        n = n.return
                    }
                    if (a == null) throw Error(T(160));
                    switch (a.tag) {
                        case 27:
                            var i = a.stateNode,
                                l = Xs(t);
                            eu(t, l, i);
                            break;
                        case 5:
                            var u = a.stateNode;
                            a.flags & 32 && (zn(u, ""), a.flags &= -33);
                            var s = Xs(t);
                            eu(t, s, u);
                            break;
                        case 3:
                        case 4:
                            var r = a.stateNode.containerInfo,
                                o = Xs(t);
                            Ur(t, o, r);
                            break;
                        default:
                            throw Error(T(161))
                    }
                } catch (d) {
                    j(t, t.return, d)
                }
                t.flags &= -3
            }
            e & 4096 && (t.flags &= -4097)
        }

        function nm(t) {
            if (t.subtreeFlags & 1024)
                for (t = t.child; t !== null;) {
                    var e = t;
                    nm(e), e.tag === 5 && e.flags & 1024 && e.stateNode.reset(), t = t.sibling
                }
        }

        function Re(t, e) {
            if (e.subtreeFlags & 8772)
                for (e = e.child; e !== null;) $h(t, e.alternate, e), e = e.sibling
        }

        function Ua(t) {
            for (t = t.child; t !== null;) {
                var e = t;
                switch (e.tag) {
                    case 0:
                    case 11:
                    case 14:
                    case 15:
                        ga(4, e, e.return), Ua(e);
                        break;
                    case 1:
                        Te(e, e.return);
                        var a = e.stateNode;
                        typeof a.componentWillUnmount == "function" && Kh(e, e.return, a), Ua(e);
                        break;
                    case 27:
                        Ei(e.stateNode);
                    case 26:
                    case 5:
                        Te(e, e.return), Ua(e);
                        break;
                    case 22:
                        e.memoizedState === null && Ua(e);
                        break;
                    case 30:
                        Ua(e);
                        break;
                    default:
                        Ua(e)
                }
                t = t.sibling
            }
        }

        function Oe(t, e, a) {
            for (a = a && (e.subtreeFlags & 8772) !== 0, e = e.child; e !== null;) {
                var n = e.alternate,
                    i = t,
                    l = e,
                    u = l.flags;
                switch (l.tag) {
                    case 0:
                    case 11:
                    case 15:
                        Oe(i, l, a), Xi(4, l);
                        break;
                    case 1:
                        if (Oe(i, l, a), n = l, i = n.stateNode, typeof i.componentDidMount == "function") try {
                            i.componentDidMount()
                        } catch (o) {
                            j(n, n.return, o)
                        }
                        if (n = l, i = n.updateQueue, i !== null) {
                            var s = n.stateNode;
                            try {
                                var r = i.shared.hiddenCallbacks;
                                if (r !== null)
                                    for (i.shared.hiddenCallbacks = null, i = 0; i < r.length; i++) th(r[i], s)
                            } catch (o) {
                                j(n, n.return, o)
                            }
                        }
                        a && u & 64 && Zh(l), gi(l, l.return);
                        break;
                    case 27:
                        Ph(l);
                    case 26:
                    case 5:
                        Oe(i, l, a), a && n === null && u & 4 && Jh(l), gi(l, l.return);
                        break;
                    case 12:
                        Oe(i, l, a);
                        break;
                    case 31:
                        Oe(i, l, a), a && u & 4 && tm(i, l);
                        break;
                    case 13:
                        Oe(i, l, a), a && u & 4 && em(i, l);
                        break;
                    case 22:
                        l.memoizedState === null && Oe(i, l, a), gi(l, l.return);
                        break;
                    case 30:
                        break;
                    default:
                        Oe(i, l, a)
                }
                e = e.sibling
            }
        }

        function Uo(t, e) {
            var a = null;
            t !== null && t.memoizedState !== null && t.memoizedState.cachePool !== null && (a = t.memoizedState.cachePool.pool), t = null, e.memoizedState !== null && e.memoizedState.cachePool !== null && (t = e.memoizedState.cachePool.pool), t !== a && (t != null && t.refCount++, a != null && ji(a))
        }

        function _o(t, e) {
            t = null, e.alternate !== null && (t = e.alternate.memoizedState.cache), e = e.memoizedState.cache, e !== t && (e.refCount++, t != null && ji(t))
        }

        function me(t, e, a, n) {
            if (e.subtreeFlags & 10256)
                for (e = e.child; e !== null;) im(t, e, a, n), e = e.sibling
        }

        function im(t, e, a, n) {
            var i = e.flags;
            switch (e.tag) {
                case 0:
                case 11:
                case 15:
                    me(t, e, a, n), i & 2048 && Xi(9, e);
                    break;
                case 1:
                    me(t, e, a, n);
                    break;
                case 3:
                    me(t, e, a, n), i & 2048 && (t = null, e.alternate !== null && (t = e.alternate.memoizedState.cache), e = e.memoizedState.cache, e !== t && (e.refCount++, t != null && ji(t)));
                    break;
                case 12:
                    if (i & 2048) {
                        me(t, e, a, n), t = e.stateNode;
                        try {
                            var l = e.memoizedProps,
                                u = l.id,
                                s = l.onPostCommit;
                            typeof s == "function" && s(u, e.alternate === null ? "mount" : "update", t.passiveEffectDuration, -0)
                        } catch (r) {
                            j(e, e.return, r)
                        }
                    } else me(t, e, a, n);
                    break;
                case 31:
                    me(t, e, a, n);
                    break;
                case 13:
                    me(t, e, a, n);
                    break;
                case 23:
                    break;
                case 22:
                    l = e.stateNode, u = e.alternate, e.memoizedState !== null ? l._visibility & 2 ? me(t, e, a, n) : bi(t, e) : l._visibility & 2 ? me(t, e, a, n) : (l._visibility |= 2, ln(t, e, a, n, (e.subtreeFlags & 10256) !== 0 || !1)), i & 2048 && Uo(u, e);
                    break;
                case 24:
                    me(t, e, a, n), i & 2048 && _o(e.alternate, e);
                    break;
                default:
                    me(t, e, a, n)
            }
        }

        function ln(t, e, a, n, i) {
            for (i = i && ((e.subtreeFlags & 10256) !== 0 || !1), e = e.child; e !== null;) {
                var l = t,
                    u = e,
                    s = a,
                    r = n,
                    o = u.flags;
                switch (u.tag) {
                    case 0:
                    case 11:
                    case 15:
                        ln(l, u, s, r, i), Xi(8, u);
                        break;
                    case 23:
                        break;
                    case 22:
                        var d = u.stateNode;
                        u.memoizedState !== null ? d._visibility & 2 ? ln(l, u, s, r, i) : bi(l, u) : (d._visibility |= 2, ln(l, u, s, r, i)), i && o & 2048 && Uo(u.alternate, u);
                        break;
                    case 24:
                        ln(l, u, s, r, i), i && o & 2048 && _o(u.alternate, u);
                        break;
                    default:
                        ln(l, u, s, r, i)
                }
                e = e.sibling
            }
        }

        function bi(t, e) {
            if (e.subtreeFlags & 10256)
                for (e = e.child; e !== null;) {
                    var a = t,
                        n = e,
                        i = n.flags;
                    switch (n.tag) {
                        case 22:
                            bi(a, n), i & 2048 && Uo(n.alternate, n);
                            break;
                        case 24:
                            bi(a, n), i & 2048 && _o(n.alternate, n);
                            break;
                        default:
                            bi(a, n)
                    }
                    e = e.sibling
                }
        }
        var oi = 8192;

        function nn(t, e, a) {
            if (t.subtreeFlags & oi)
                for (t = t.child; t !== null;) lm(t, e, a), t = t.sibling
        }

        function lm(t, e, a) {
            switch (t.tag) {
                case 26:
                    nn(t, e, a), t.flags & oi && t.memoizedState !== null && Av(a, pe, t.memoizedState, t.memoizedProps);
                    break;
                case 5:
                    nn(t, e, a);
                    break;
                case 3:
                case 4:
                    var n = pe;
                    pe = ou(t.stateNode.containerInfo), nn(t, e, a), pe = n;
                    break;
                case 22:
                    t.memoizedState === null && (n = t.alternate, n !== null && n.memoizedState !== null ? (n = oi, oi = 16777216, nn(t, e, a), oi = n) : nn(t, e, a));
                    break;
                default:
                    nn(t, e, a)
            }
        }

        function um(t) {
            var e = t.alternate;
            if (e !== null && (t = e.child, t !== null)) {
                e.child = null;
                do e = t.sibling, t.sibling = null, t = e; while (t !== null)
            }
        }

        function ai(t) {
            var e = t.deletions;
            if ((t.flags & 16) !== 0) {
                if (e !== null)
                    for (var a = 0; a < e.length; a++) {
                        var n = e[a];
                        gt = n, rm(n, t)
                    }
                um(t)
            }
            if (t.subtreeFlags & 10256)
                for (t = t.child; t !== null;) sm(t), t = t.sibling
        }

        function sm(t) {
            switch (t.tag) {
                case 0:
                case 11:
                case 15:
                    ai(t), t.flags & 2048 && ga(9, t, t.return);
                    break;
                case 3:
                    ai(t);
                    break;
                case 12:
                    ai(t);
                    break;
                case 22:
                    var e = t.stateNode;
                    t.memoizedState !== null && e._visibility & 2 && (t.return === null || t.return.tag !== 13) ? (e._visibility &= -3, _l(t)) : ai(t);
                    break;
                default:
                    ai(t)
            }
        }

        function _l(t) {
            var e = t.deletions;
            if ((t.flags & 16) !== 0) {
                if (e !== null)
                    for (var a = 0; a < e.length; a++) {
                        var n = e[a];
                        gt = n, rm(n, t)
                    }
                um(t)
            }
            for (t = t.child; t !== null;) {
                switch (e = t, e.tag) {
                    case 0:
                    case 11:
                    case 15:
                        ga(8, e, e.return), _l(e);
                        break;
                    case 22:
                        a = e.stateNode, a._visibility & 2 && (a._visibility &= -3, _l(e));
                        break;
                    default:
                        _l(e)
                }
                t = t.sibling
            }
        }

        function rm(t, e) {
            for (; gt !== null;) {
                var a = gt;
                switch (a.tag) {
                    case 0:
                    case 11:
                    case 15:
                        ga(8, a, e);
                        break;
                    case 23:
                    case 22:
                        if (a.memoizedState !== null && a.memoizedState.cachePool !== null) {
                            var n = a.memoizedState.cachePool.pool;
                            n != null && n.refCount++
                        }
                        break;
                    case 24:
                        ji(a.memoizedState.cache)
                }
                if (n = a.child, n !== null) n.return = a, gt = n;
                else t: for (a = t; gt !== null;) {
                    n = gt;
                    var i = n.sibling,
                        l = n.return;
                    if (Wh(n), n === a) {
                        gt = null;
                        break t
                    }
                    if (i !== null) {
                        i.return = l, gt = i;
                        break t
                    }
                    gt = l
                }
            }
        }
        var Vy = {
                getCacheForType: function(t) {
                    var e = xt(mt),
                        a = e.data.get(t);
                    return a === void 0 && (a = t(), e.data.set(t, a)), a
                },
                cacheSignal: function() {
                    return xt(mt).controller.signal
                }
            },
            jy = typeof WeakMap == "function" ? WeakMap : Map,
            G = 0,
            J = null,
            H = null,
            q = 0,
            V = 0,
            jt = null,
            ia = !1,
            Yn = !1,
            Bo = !1,
            Xe = 0,
            st = 0,
            ba = 0,
            qa = 0,
            No = 0,
            Zt = 0,
            On = 0,
            Si = null,
            Lt = null,
            _r = !1,
            Au = 0,
            om = 0,
            au = 1 / 0,
            nu = null,
            fa = null,
            yt = 0,
            da = null,
            Un = null,
            Ge = 0,
            Br = 0,
            Nr = null,
            cm = null,
            Ti = 0,
            Hr = null;

        function Pt() {
            return (G & 2) !== 0 && q !== 0 ? q & -q : D.T !== null ? qo() : bd()
        }

        function fm() {
            if (Zt === 0)
                if ((q & 536870912) === 0 || L) {
                    var t = rl;
                    rl <<= 1, (rl & 3932160) === 0 && (rl = 262144), Zt = t
                } else Zt = 536870912;
            return t = Wt.current, t !== null && (t.flags |= 32), Zt
        }

        function Gt(t, e, a) {
            (t === J && (V === 2 || V === 9) || t.cancelPendingCommit !== null) && (_n(t, 0), la(t, q, Zt, !1)), Gi(t, a), ((G & 2) === 0 || t !== J) && (t === J && ((G & 2) === 0 && (qa |= a), st === 4 && la(t, q, Zt, !1)), ke(t))
        }

        function dm(t, e, a) {
            if ((G & 6) !== 0) throw Error(T(327));
            var n = !a && (e & 127) === 0 && (e & t.expiredLanes) === 0 || Li(t, e),
                i = n ? Zy(t, e) : Ks(t, e, !0),
                l = n;
            do {
                if (i === 0) {
                    Yn && !n && la(t, e, 0, !1);
                    break
                } else {
                    if (a = t.current.alternate, l && !Qy(a)) {
                        i = Ks(t, e, !1), l = !1;
                        continue
                    }
                    if (i === 2) {
                        if (l = e, t.errorRecoveryDisabledLanes & l) var u = 0;
                        else u = t.pendingLanes & -536870913, u = u !== 0 ? u : u & 536870912 ? 536870912 : 0;
                        if (u !== 0) {
                            e = u;
                            t: {
                                var s = t;i = Si;
                                var r = s.current.memoizedState.isDehydrated;
                                if (r && (_n(s, u).flags |= 256), u = Ks(s, u, !1), u !== 2) {
                                    if (Bo && !r) {
                                        s.errorRecoveryDisabledLanes |= l, qa |= l, i = 4;
                                        break t
                                    }
                                    l = Lt, Lt = i, l !== null && (Lt === null ? Lt = l : Lt.push.apply(Lt, l))
                                }
                                i = u
                            }
                            if (l = !1, i !== 2) continue
                        }
                    }
                    if (i === 1) {
                        _n(t, 0), la(t, e, 0, !0);
                        break
                    }
                    t: {
                        switch (n = t, l = i, l) {
                            case 0:
                            case 1:
                                throw Error(T(345));
                            case 4:
                                if ((e & 4194048) !== e) break;
                            case 6:
                                la(n, e, Zt, !ia);
                                break t;
                            case 2:
                                Lt = null;
                                break;
                            case 3:
                            case 5:
                                break;
                            default:
                                throw Error(T(329))
                        }
                        if ((e & 62914560) === e && (i = Au + 300 - Kt(), 10 < i)) {
                            if (la(n, e, Zt, !ia), mu(n, 0, !0) !== 0) break t;
                            Ge = e, n.timeoutHandle = Om(Df.bind(null, n, a, Lt, nu, _r, e, Zt, qa, On, ia, l, "Throttled", -0, 0), i);
                            break t
                        }
                        Df(n, a, Lt, nu, _r, e, Zt, qa, On, ia, l, null, -0, 0)
                    }
                }
                break
            } while (!0);
            ke(t)
        }

        function Df(t, e, a, n, i, l, u, s, r, o, d, h, c, p) {
            if (t.timeoutHandle = -1, h = e.subtreeFlags, h & 8192 || (h & 16785408) === 16785408) {
                h = {
                    stylesheets: null,
                    count: 0,
                    imgCount: 0,
                    imgBytes: 0,
                    suspenseyImages: [],
                    waitingForImages: !0,
                    waitingForViewTransition: !1,
                    unsuspend: Ne
                }, lm(e, l, h);
                var b = (l & 62914560) === l ? Au - Kt() : (l & 4194048) === l ? om - Kt() : 0;
                if (b = xv(h, b), b !== null) {
                    Ge = l, t.cancelPendingCommit = b(Of.bind(null, t, e, l, a, n, i, u, s, r, d, h, null, c, p)), la(t, l, u, !o);
                    return
                }
            }
            Of(t, e, l, a, n, i, u, s, r)
        }

        function Qy(t) {
            for (var e = t;;) {
                var a = e.tag;
                if ((a === 0 || a === 11 || a === 15) && e.flags & 16384 && (a = e.updateQueue, a !== null && (a = a.stores, a !== null)))
                    for (var n = 0; n < a.length; n++) {
                        var i = a[n],
                            l = i.getSnapshot;
                        i = i.value;
                        try {
                            if (!$t(l(), i)) return !1
                        } catch {
                            return !1
                        }
                    }
                if (a = e.child, e.subtreeFlags & 16384 && a !== null) a.return = e, e = a;
                else {
                    if (e === t) break;
                    for (; e.sibling === null;) {
                        if (e.return === null || e.return === t) return !0;
                        e = e.return
                    }
                    e.sibling.return = e.return, e = e.sibling
                }
            }
            return !0
        }

        function la(t, e, a, n) {
            e &= ~No, e &= ~qa, t.suspendedLanes |= e, t.pingedLanes &= ~e, n && (t.warmLanes |= e), n = t.expirationTimes;
            for (var i = e; 0 < i;) {
                var l = 31 - Ft(i),
                    u = 1 << l;
                n[l] = -1, i &= ~u
            }
            a !== 0 && yd(t, a, e)
        }

        function xu() {
            return (G & 6) === 0 ? (Zi(0, !1), !1) : !0
        }

        function Ho() {
            if (H !== null) {
                if (V === 0) var t = H.return;
                else t = H, He = Ja = null, Eo(t), Mn = null, Ci = 0, t = H;
                for (; t !== null;) Xh(t.alternate, t), t = t.return;
                H = null
            }
        }

        function _n(t, e) {
            var a = t.timeoutHandle;
            a !== -1 && (t.timeoutHandle = -1, rv(a)), a = t.cancelPendingCommit, a !== null && (t.cancelPendingCommit = null, a()), Ge = 0, Ho(), J = t, H = a = qe(t.current, null), q = e, V = 0, jt = null, ia = !1, Yn = Li(t, e), Bo = !1, On = Zt = No = qa = ba = st = 0, Lt = Si = null, _r = !1, (e & 8) !== 0 && (e |= e & 32);
            var n = t.entangledLanes;
            if (n !== 0)
                for (t = t.entanglements, n &= e; 0 < n;) {
                    var i = 31 - Ft(n),
                        l = 1 << i;
                    e |= t[i], n &= ~l
                }
            return Xe = e, gu(), a
        }

        function hm(t, e) {
            _ = null, D.H = Ri, e === Gn || e === Su ? (e = rf(), V = 3) : e === po ? (e = rf(), V = 4) : V = e === Ro ? 8 : e !== null && typeof e == "object" && typeof e.then == "function" ? 6 : 1, jt = e, H === null && (st = 1, Il(t, se(e, t.current)))
        }

        function mm() {
            var t = Wt.current;
            return t === null ? !0 : (q & 4194048) === q ? oe === null : (q & 62914560) === q || (q & 536870912) !== 0 ? t === oe : !1
        }

        function pm() {
            var t = D.H;
            return D.H = Ri, t === null ? Ri : t
        }

        function ym() {
            var t = D.A;
            return D.A = Vy, t
        }

        function iu() {
            st = 4, ia || (q & 4194048) !== q && Wt.current !== null || (Yn = !0), (ba & 134217727) === 0 && (qa & 134217727) === 0 || J === null || la(J, q, Zt, !1)
        }

        function Ks(t, e, a) {
            var n = G;
            G |= 2;
            var i = pm(),
                l = ym();
            (J !== t || q !== e) && (nu = null, _n(t, e)), e = !1;
            var u = st;
            t: do try {
                    if (V !== 0 && H !== null) {
                        var s = H,
                            r = jt;
                        switch (V) {
                            case 8:
                                Ho(), u = 6;
                                break t;
                            case 3:
                            case 2:
                            case 9:
                            case 6:
                                Wt.current === null && (e = !0);
                                var o = V;
                                if (V = 0, jt = null, gn(t, s, r, o), a && Yn) {
                                    u = 0;
                                    break t
                                }
                                break;
                            default:
                                o = V, V = 0, jt = null, gn(t, s, r, o)
                        }
                    }
                    Xy(), u = st;
                    break
                } catch (d) {
                    hm(t, d)
                }
                while (!0);
                return e && t.shellSuspendCounter++, He = Ja = null, G = n, D.H = i, D.A = l, H === null && (J = null, q = 0, gu()), u
        }

        function Xy() {
            for (; H !== null;) vm(H)
        }

        function Zy(t, e) {
            var a = G;
            G |= 2;
            var n = pm(),
                i = ym();
            J !== t || q !== e ? (nu = null, au = Kt() + 500, _n(t, e)) : Yn = Li(t, e);
            t: do try {
                    if (V !== 0 && H !== null) {
                        e = H;
                        var l = jt;
                        e: switch (V) {
                            case 1:
                                V = 0, jt = null, gn(t, e, l, 1);
                                break;
                            case 2:
                            case 9:
                                if (sf(l)) {
                                    V = 0, jt = null, Rf(e);
                                    break
                                }
                                e = function() {
                                    V !== 2 && V !== 9 || J !== t || (V = 7), ke(t)
                                }, l.then(e, e);
                                break t;
                            case 3:
                                V = 7;
                                break t;
                            case 4:
                                V = 5;
                                break t;
                            case 7:
                                sf(l) ? (V = 0, jt = null, Rf(e)) : (V = 0, jt = null, gn(t, e, l, 7));
                                break;
                            case 5:
                                var u = null;
                                switch (H.tag) {
                                    case 26:
                                        u = H.memoizedState;
                                    case 5:
                                    case 27:
                                        var s = H;
                                        if (u ? Hm(u) : s.stateNode.complete) {
                                            V = 0, jt = null;
                                            var r = s.sibling;
                                            if (r !== null) H = r;
                                            else {
                                                var o = s.return;
                                                o !== null ? (H = o, wu(o)) : H = null
                                            }
                                            break e
                                        }
                                }
                                V = 0, jt = null, gn(t, e, l, 5);
                                break;
                            case 6:
                                V = 0, jt = null, gn(t, e, l, 6);
                                break;
                            case 8:
                                Ho(), st = 6;
                                break t;
                            default:
                                throw Error(T(462))
                        }
                    }
                    Ky();
                    break
                } catch (d) {
                    hm(t, d)
                }
                while (!0);
                return He = Ja = null, D.H = n, D.A = i, G = a, H !== null ? 0 : (J = null, q = 0, gu(), st)
        }

        function Ky() {
            for (; H !== null && !y0();) vm(H)
        }

        function vm(t) {
            var e = Qh(t.alternate, t, Xe);
            t.memoizedProps = t.pendingProps, e === null ? wu(t) : H = e
        }

        function Rf(t) {
            var e = t,
                a = e.alternate;
            switch (e.tag) {
                case 15:
                case 0:
                    e = kf(a, e, e.pendingProps, e.type, void 0, q);
                    break;
                case 11:
                    e = kf(a, e, e.pendingProps, e.type.render, e.ref, q);
                    break;
                case 5:
                    Eo(e);
                default:
                    Xh(a, e), e = H = Xd(e, Xe), e = Qh(a, e, Xe)
            }
            t.memoizedProps = t.pendingProps, e === null ? wu(t) : H = e
        }

        function gn(t, e, a, n) {
            He = Ja = null, Eo(e), Mn = null, Ci = 0;
            var i = e.return;
            try {
                if (By(t, i, e, a, q)) {
                    st = 1, Il(t, se(a, t.current)), H = null;
                    return
                }
            } catch (l) {
                if (i !== null) throw H = i, l;
                st = 1, Il(t, se(a, t.current)), H = null;
                return
            }
            e.flags & 32768 ? (L || n === 1 ? t = !0 : Yn || (q & 536870912) !== 0 ? t = !1 : (ia = t = !0, (n === 2 || n === 9 || n === 3 || n === 6) && (n = Wt.current, n !== null && n.tag === 13 && (n.flags |= 16384))), gm(e, t)) : wu(e)
        }

        function wu(t) {
            var e = t;
            do {
                if ((e.flags & 32768) !== 0) {
                    gm(e, ia);
                    return
                }
                t = e.return;
                var a = qy(e.alternate, e, Xe);
                if (a !== null) {
                    H = a;
                    return
                }
                if (e = e.sibling, e !== null) {
                    H = e;
                    return
                }
                H = e = t
            } while (e !== null);
            st === 0 && (st = 5)
        }

        function gm(t, e) {
            do {
                var a = Ly(t.alternate, t);
                if (a !== null) {
                    a.flags &= 32767, H = a;
                    return
                }
                if (a = t.return, a !== null && (a.flags |= 32768, a.subtreeFlags = 0, a.deletions = null), !e && (t = t.sibling, t !== null)) {
                    H = t;
                    return
                }
                H = t = a
            } while (t !== null);
            st = 6, H = null
        }

        function Of(t, e, a, n, i, l, u, s, r) {
            t.cancelPendingCommit = null;
            do zu(); while (yt !== 0);
            if ((G & 6) !== 0) throw Error(T(327));
            if (e !== null) {
                if (e === t.current) throw Error(T(177));
                if (l = e.lanes | e.childLanes, l |= so, x0(t, a, l, u, s, r), t === J && (H = J = null, q = 0), Un = e, da = t, Ge = a, Br = l, Nr = i, cm = n, (e.subtreeFlags & 10256) !== 0 || (e.flags & 10256) !== 0 ? (t.callbackNode = null, t.callbackPriority = 0, $y(Vl, function() {
                        return Mm(), null
                    })) : (t.callbackNode = null, t.callbackPriority = 0), n = (e.flags & 13878) !== 0, (e.subtreeFlags & 13878) !== 0 || n) {
                    n = D.T, D.T = null, i = Y.p, Y.p = 2, u = G, G |= 4;
                    try {
                        Gy(t, e, a)
                    } finally {
                        G = u, Y.p = i, D.T = n
                    }
                }
                yt = 1, bm(), Sm(), Tm()
            }
        }

        function bm() {
            if (yt === 1) {
                yt = 0;
                var t = da,
                    e = Un,
                    a = (e.flags & 13878) !== 0;
                if ((e.subtreeFlags & 13878) !== 0 || a) {
                    a = D.T, D.T = null;
                    var n = Y.p;
                    Y.p = 2;
                    var i = G;
                    G |= 4;
                    try {
                        am(e, t);
                        var l = Yr,
                            u = Hd(t.containerInfo),
                            s = l.focusedElem,
                            r = l.selectionRange;
                        if (u !== s && s && s.ownerDocument && Nd(s.ownerDocument.documentElement, s)) {
                            if (r !== null && uo(s)) {
                                var o = r.start,
                                    d = r.end;
                                if (d === void 0 && (d = o), "selectionStart" in s) s.selectionStart = o, s.selectionEnd = Math.min(d, s.value.length);
                                else {
                                    var h = s.ownerDocument || document,
                                        c = h && h.defaultView || window;
                                    if (c.getSelection) {
                                        var p = c.getSelection(),
                                            b = s.textContent.length,
                                            g = Math.min(r.start, b),
                                            E = r.end === void 0 ? g : Math.min(r.end, b);
                                        !p.extend && g > E && (u = E, E = g, g = u);
                                        var y = Ic(s, g),
                                            m = Ic(s, E);
                                        if (y && m && (p.rangeCount !== 1 || p.anchorNode !== y.node || p.anchorOffset !== y.offset || p.focusNode !== m.node || p.focusOffset !== m.offset)) {
                                            var v = h.createRange();
                                            v.setStart(y.node, y.offset), p.removeAllRanges(), g > E ? (p.addRange(v), p.extend(m.node, m.offset)) : (v.setEnd(m.node, m.offset), p.addRange(v))
                                        }
                                    }
                                }
                            }
                            for (h = [], p = s; p = p.parentNode;) p.nodeType === 1 && h.push({
                                element: p,
                                left: p.scrollLeft,
                                top: p.scrollTop
                            });
                            for (typeof s.focus == "function" && s.focus(), s = 0; s < h.length; s++) {
                                var S = h[s];
                                S.element.scrollLeft = S.left, S.element.scrollTop = S.top
                            }
                        }
                        du = !!Gr, Yr = Gr = null
                    } finally {
                        G = i, Y.p = n, D.T = a
                    }
                }
                t.current = e, yt = 2
            }
        }

        function Sm() {
            if (yt === 2) {
                yt = 0;
                var t = da,
                    e = Un,
                    a = (e.flags & 8772) !== 0;
                if ((e.subtreeFlags & 8772) !== 0 || a) {
                    a = D.T, D.T = null;
                    var n = Y.p;
                    Y.p = 2;
                    var i = G;
                    G |= 4;
                    try {
                        $h(t, e.alternate, e)
                    } finally {
                        G = i, Y.p = n, D.T = a
                    }
                }
                yt = 3
            }
        }

        function Tm() {
            if (yt === 4 || yt === 3) {
                yt = 0, v0();
                var t = da,
                    e = Un,
                    a = Ge,
                    n = cm;
                (e.subtreeFlags & 10256) !== 0 || (e.flags & 10256) !== 0 ? yt = 5 : (yt = 0, Un = da = null, Em(t, t.pendingLanes));
                var i = t.pendingLanes;
                if (i === 0 && (fa = null), Ir(a), e = e.stateNode, Jt && typeof Jt.onCommitFiberRoot == "function") try {
                    Jt.onCommitFiberRoot(qi, e, void 0, (e.current.flags & 128) === 128)
                } catch {}
                if (n !== null) {
                    e = D.T, i = Y.p, Y.p = 2, D.T = null;
                    try {
                        for (var l = t.onRecoverableError, u = 0; u < n.length; u++) {
                            var s = n[u];
                            l(s.value, {
                                componentStack: s.stack
                            })
                        }
                    } finally {
                        D.T = e, Y.p = i
                    }
                }(Ge & 3) !== 0 && zu(), ke(t), i = t.pendingLanes, (a & 261930) !== 0 && (i & 42) !== 0 ? t === Hr ? Ti++ : (Ti = 0, Hr = t) : Ti = 0, Zi(0, !1)
            }
        }

        function Em(t, e) {
            (t.pooledCacheLanes &= e) === 0 && (e = t.pooledCache, e != null && (t.pooledCache = null, ji(e)))
        }

        function zu() {
            return bm(), Sm(), Tm(), Mm()
        }

        function Mm() {
            if (yt !== 5) return !1;
            var t = da,
                e = Br;
            Br = 0;
            var a = Ir(Ge),
                n = D.T,
                i = Y.p;
            try {
                Y.p = 32 > a ? 32 : a, D.T = null, a = Nr, Nr = null;
                var l = da,
                    u = Ge;
                if (yt = 0, Un = da = null, Ge = 0, (G & 6) !== 0) throw Error(T(331));
                var s = G;
                if (G |= 4, sm(l.current), im(l, l.current, u, a), G = s, Zi(0, !1), Jt && typeof Jt.onPostCommitFiberRoot == "function") try {
                    Jt.onPostCommitFiberRoot(qi, l)
                } catch {}
                return !0
            } finally {
                Y.p = i, D.T = n, Em(t, e)
            }
        }

        function Uf(t, e, a) {
            e = se(a, e), e = Dr(t.stateNode, e, 2), t = ca(t, e, 2), t !== null && (Gi(t, 2), ke(t))
        }

        function j(t, e, a) {
            if (t.tag === 3) Uf(t, t, a);
            else
                for (; e !== null;) {
                    if (e.tag === 3) {
                        Uf(e, t, a);
                        break
                    } else if (e.tag === 1) {
                        var n = e.stateNode;
                        if (typeof e.type.getDerivedStateFromError == "function" || typeof n.componentDidCatch == "function" && (fa === null || !fa.has(n))) {
                            t = se(a, t), a = qh(2), n = ca(e, a, 2), n !== null && (Lh(a, n, e, t), Gi(n, 2), ke(n));
                            break
                        }
                    }
                    e = e.return
                }
        }

        function Js(t, e, a) {
            var n = t.pingCache;
            if (n === null) {
                n = t.pingCache = new jy;
                var i = new Set;
                n.set(e, i)
            } else i = n.get(e), i === void 0 && (i = new Set, n.set(e, i));
            i.has(a) || (Bo = !0, i.add(a), t = Jy.bind(null, t, e, a), e.then(t, t))
        }

        function Jy(t, e, a) {
            var n = t.pingCache;
            n !== null && n.delete(e), t.pingedLanes |= t.suspendedLanes & a, t.warmLanes &= ~a, J === t && (q & a) === a && (st === 4 || st === 3 && (q & 62914560) === q && 300 > Kt() - Au ? (G & 2) === 0 && _n(t, 0) : No |= a, On === q && (On = 0)), ke(t)
        }

        function km(t, e) {
            e === 0 && (e = pd()), t = Ka(t, e), t !== null && (Gi(t, e), ke(t))
        }

        function Fy(t) {
            var e = t.memoizedState,
                a = 0;
            e !== null && (a = e.retryLane), km(t, a)
        }

        function Py(t, e) {
            var a = 0;
            switch (t.tag) {
                case 31:
                case 13:
                    var n = t.stateNode,
                        i = t.memoizedState;
                    i !== null && (a = i.retryLane);
                    break;
                case 19:
                    n = t.stateNode;
                    break;
                case 22:
                    n = t.stateNode._retryCache;
                    break;
                default:
                    throw Error(T(314))
            }
            n !== null && n.delete(e), km(t, a)
        }

        function $y(t, e) {
            return $r(t, e)
        }
        var lu = null,
            un = null,
            qr = !1,
            uu = !1,
            Fs = !1,
            ua = 0;

        function ke(t) {
            t !== un && t.next === null && (un === null ? lu = un = t : un = un.next = t), uu = !0, qr || (qr = !0, Iy())
        }

        function Zi(t, e) {
            if (!Fs && uu) {
                Fs = !0;
                do
                    for (var a = !1, n = lu; n !== null;) {
                        if (!e)
                            if (t !== 0) {
                                var i = n.pendingLanes;
                                if (i === 0) var l = 0;
                                else {
                                    var u = n.suspendedLanes,
                                        s = n.pingedLanes;
                                    l = (1 << 31 - Ft(42 | t) + 1) - 1, l &= i & ~(u & ~s), l = l & 201326741 ? l & 201326741 | 1 : l ? l | 2 : 0
                                }
                                l !== 0 && (a = !0, _f(n, l))
                            } else l = q, l = mu(n, n === J ? l : 0, n.cancelPendingCommit !== null || n.timeoutHandle !== -1), (l & 3) === 0 || Li(n, l) || (a = !0, _f(n, l));
                        n = n.next
                    }
                while (a);
                Fs = !1
            }
        }

        function Wy() {
            Am()
        }

        function Am() {
            uu = qr = !1;
            var t = 0;
            ua !== 0 && sv() && (t = ua);
            for (var e = Kt(), a = null, n = lu; n !== null;) {
                var i = n.next,
                    l = xm(n, e);
                l === 0 ? (n.next = null, a === null ? lu = i : a.next = i, i === null && (un = a)) : (a = n, (t !== 0 || (l & 3) !== 0) && (uu = !0)), n = i
            }
            yt !== 0 && yt !== 5 || Zi(t, !1), ua !== 0 && (ua = 0)
        }

        function xm(t, e) {
            for (var a = t.suspendedLanes, n = t.pingedLanes, i = t.expirationTimes, l = t.pendingLanes & -62914561; 0 < l;) {
                var u = 31 - Ft(l),
                    s = 1 << u,
                    r = i[u];
                r === -1 ? ((s & a) === 0 || (s & n) !== 0) && (i[u] = A0(s, e)) : r <= e && (t.expiredLanes |= s), l &= ~s
            }
            if (e = J, a = q, a = mu(t, t === e ? a : 0, t.cancelPendingCommit !== null || t.timeoutHandle !== -1), n = t.callbackNode, a === 0 || t === e && (V === 2 || V === 9) || t.cancelPendingCommit !== null) return n !== null && n !== null && ks(n), t.callbackNode = null, t.callbackPriority = 0;
            if ((a & 3) === 0 || Li(t, a)) {
                if (e = a & -a, e === t.callbackPriority) return e;
                switch (n !== null && ks(n), Ir(a)) {
                    case 2:
                    case 8:
                        a = hd;
                        break;
                    case 32:
                        a = Vl;
                        break;
                    case 268435456:
                        a = md;
                        break;
                    default:
                        a = Vl
                }
                return n = wm.bind(null, t), a = $r(a, n), t.callbackPriority = e, t.callbackNode = a, e
            }
            return n !== null && n !== null && ks(n), t.callbackPriority = 2, t.callbackNode = null, 2
        }

        function wm(t, e) {
            if (yt !== 0 && yt !== 5) return t.callbackNode = null, t.callbackPriority = 0, null;
            var a = t.callbackNode;
            if (zu() && t.callbackNode !== a) return null;
            var n = q;
            return n = mu(t, t === J ? n : 0, t.cancelPendingCommit !== null || t.timeoutHandle !== -1), n === 0 ? null : (dm(t, n, e), xm(t, Kt()), t.callbackNode != null && t.callbackNode === a ? wm.bind(null, t) : null)
        }

        function _f(t, e) {
            if (zu()) return null;
            dm(t, e, !0)
        }

        function Iy() {
            ov(function() {
                (G & 6) !== 0 ? $r(dd, Wy) : Am()
            })
        }

        function qo() {
            if (ua === 0) {
                var t = Cn;
                t === 0 && (t = sl, sl <<= 1, (sl & 261888) === 0 && (sl = 256)), ua = t
            }
            return ua
        }

        function Bf(t) {
            return t == null || typeof t == "symbol" || typeof t == "boolean" ? null : typeof t == "function" ? t : Al("" + t)
        }

        function Nf(t, e) {
            var a = e.ownerDocument.createElement("input");
            return a.name = e.name, a.value = e.value, t.id && a.setAttribute("form", t.id), e.parentNode.insertBefore(a, e), t = new FormData(t), a.parentNode.removeChild(a), t
        }

        function tv(t, e, a, n, i) {
            if (e === "submit" && a && a.stateNode === i) {
                var l = Bf((i[Yt] || null).action),
                    u = n.submitter;
                u && (e = (e = u[Yt] || null) ? Bf(e.formAction) : u.getAttribute("formAction"), e !== null && (l = e, u = null));
                var s = new pu("action", "action", null, n, i);
                t.push({
                    event: s,
                    listeners: [{
                        instance: null,
                        listener: function() {
                            if (n.defaultPrevented) {
                                if (ua !== 0) {
                                    var r = u ? Nf(i, u) : new FormData(i);
                                    zr(a, {
                                        pending: !0,
                                        data: r,
                                        method: i.method,
                                        action: l
                                    }, null, r)
                                }
                            } else typeof l == "function" && (s.preventDefault(), r = u ? Nf(i, u) : new FormData(i), zr(a, {
                                pending: !0,
                                data: r,
                                method: i.method,
                                action: l
                            }, l, r))
                        },
                        currentTarget: i
                    }]
                })
            }
        }
        for (bl = 0; bl < yr.length; bl++) Sl = yr[bl], Hf = Sl.toLowerCase(), qf = Sl[0].toUpperCase() + Sl.slice(1), ye(Hf, "on" + qf);
        var Sl, Hf, qf, bl;
        ye(Ld, "onAnimationEnd");
        ye(Gd, "onAnimationIteration");
        ye(Yd, "onAnimationStart");
        ye("dblclick", "onDoubleClick");
        ye("focusin", "onFocus");
        ye("focusout", "onBlur");
        ye(gy, "onTransitionRun");
        ye(by, "onTransitionStart");
        ye(Sy, "onTransitionCancel");
        ye(Vd, "onTransitionEnd");
        wn("onMouseEnter", ["mouseout", "mouseover"]);
        wn("onMouseLeave", ["mouseout", "mouseover"]);
        wn("onPointerEnter", ["pointerout", "pointerover"]);
        wn("onPointerLeave", ["pointerout", "pointerover"]);
        Qa("onChange", "change click focusin focusout input keydown keyup selectionchange".split(" "));
        Qa("onSelect", "focusout contextmenu dragend focusin keydown keyup mousedown mouseup selectionchange".split(" "));
        Qa("onBeforeInput", ["compositionend", "keypress", "textInput", "paste"]);
        Qa("onCompositionEnd", "compositionend focusout keydown keypress keyup mousedown".split(" "));
        Qa("onCompositionStart", "compositionstart focusout keydown keypress keyup mousedown".split(" "));
        Qa("onCompositionUpdate", "compositionupdate focusout keydown keypress keyup mousedown".split(" "));
        var Oi = "abort canplay canplaythrough durationchange emptied encrypted ended error loadeddata loadedmetadata loadstart pause play playing progress ratechange resize seeked seeking stalled suspend timeupdate volumechange waiting".split(" "),
            ev = new Set("beforetoggle cancel close invalid load scroll scrollend toggle".split(" ").concat(Oi));

        function zm(t, e) {
            e = (e & 4) !== 0;
            for (var a = 0; a < t.length; a++) {
                var n = t[a],
                    i = n.event;
                n = n.listeners;
                t: {
                    var l = void 0;
                    if (e)
                        for (var u = n.length - 1; 0 <= u; u--) {
                            var s = n[u],
                                r = s.instance,
                                o = s.currentTarget;
                            if (s = s.listener, r !== l && i.isPropagationStopped()) break t;
                            l = s, i.currentTarget = o;
                            try {
                                l(i)
                            } catch (d) {
                                Ql(d)
                            }
                            i.currentTarget = null, l = r
                        } else
                            for (u = 0; u < n.length; u++) {
                                if (s = n[u], r = s.instance, o = s.currentTarget, s = s.listener, r !== l && i.isPropagationStopped()) break t;
                                l = s, i.currentTarget = o;
                                try {
                                    l(i)
                                } catch (d) {
                                    Ql(d)
                                }
                                i.currentTarget = null, l = r
                            }
                }
            }
        }

        function N(t, e) {
            var a = e[rr];
            a === void 0 && (a = e[rr] = new Set);
            var n = t + "__bubble";
            a.has(n) || (Cm(e, t, 2, !1), a.add(n))
        }

        function Ps(t, e, a) {
            var n = 0;
            e && (n |= 4), Cm(a, t, n, e)
        }
        var Tl = "_reactListening" + Math.random().toString(36).slice(2);

        function Lo(t) {
            if (!t[Tl]) {
                t[Tl] = !0, Sd.forEach(function(a) {
                    a !== "selectionchange" && (ev.has(a) || Ps(a, !1, t), Ps(a, !0, t))
                });
                var e = t.nodeType === 9 ? t : t.ownerDocument;
                e === null || e[Tl] || (e[Tl] = !0, Ps("selectionchange", !1, e))
            }
        }

        function Cm(t, e, a, n) {
            switch (Vm(e)) {
                case 2:
                    var i = Cv;
                    break;
                case 8:
                    i = Dv;
                    break;
                default:
                    i = jo
            }
            a = i.bind(null, e, a, t), i = void 0, !hr || e !== "touchstart" && e !== "touchmove" && e !== "wheel" || (i = !0), n ? i !== void 0 ? t.addEventListener(e, a, {
                capture: !0,
                passive: i
            }) : t.addEventListener(e, a, !0) : i !== void 0 ? t.addEventListener(e, a, {
                passive: i
            }) : t.addEventListener(e, a, !1)
        }

        function $s(t, e, a, n, i) {
            var l = n;
            if ((e & 1) === 0 && (e & 2) === 0 && n !== null) t: for (;;) {
                if (n === null) return;
                var u = n.tag;
                if (u === 3 || u === 4) {
                    var s = n.stateNode.containerInfo;
                    if (s === i) break;
                    if (u === 4)
                        for (u = n.return; u !== null;) {
                            var r = u.tag;
                            if ((r === 3 || r === 4) && u.stateNode.containerInfo === i) return;
                            u = u.return
                        }
                    for (; s !== null;) {
                        if (u = on(s), u === null) return;
                        if (r = u.tag, r === 5 || r === 6 || r === 26 || r === 27) {
                            n = l = u;
                            continue t
                        }
                        s = s.parentNode
                    }
                }
                n = n.return
            }
            zd(function() {
                var o = l,
                    d = ao(a),
                    h = [];
                t: {
                    var c = jd.get(t);
                    if (c !== void 0) {
                        var p = pu,
                            b = t;
                        switch (t) {
                            case "keypress":
                                if (wl(a) === 0) break t;
                            case "keydown":
                            case "keyup":
                                p = P0;
                                break;
                            case "focusin":
                                b = "focus", p = Cs;
                                break;
                            case "focusout":
                                b = "blur", p = Cs;
                                break;
                            case "beforeblur":
                            case "afterblur":
                                p = Cs;
                                break;
                            case "click":
                                if (a.button === 2) break t;
                            case "auxclick":
                            case "dblclick":
                            case "mousedown":
                            case "mousemove":
                            case "mouseup":
                            case "mouseout":
                            case "mouseover":
                            case "contextmenu":
                                p = Qc;
                                break;
                            case "drag":
                            case "dragend":
                            case "dragenter":
                            case "dragexit":
                            case "dragleave":
                            case "dragover":
                            case "dragstart":
                            case "drop":
                                p = q0;
                                break;
                            case "touchcancel":
                            case "touchend":
                            case "touchmove":
                            case "touchstart":
                                p = I0;
                                break;
                            case Ld:
                            case Gd:
                            case Yd:
                                p = Y0;
                                break;
                            case Vd:
                                p = ey;
                                break;
                            case "scroll":
                            case "scrollend":
                                p = N0;
                                break;
                            case "wheel":
                                p = ny;
                                break;
                            case "copy":
                            case "cut":
                            case "paste":
                                p = j0;
                                break;
                            case "gotpointercapture":
                            case "lostpointercapture":
                            case "pointercancel":
                            case "pointerdown":
                            case "pointermove":
                            case "pointerout":
                            case "pointerover":
                            case "pointerup":
                                p = Zc;
                                break;
                            case "toggle":
                            case "beforetoggle":
                                p = ly
                        }
                        var g = (e & 4) !== 0,
                            E = !g && (t === "scroll" || t === "scrollend"),
                            y = g ? c !== null ? c + "Capture" : null : c;
                        g = [];
                        for (var m = o, v; m !== null;) {
                            var S = m;
                            if (v = S.stateNode, S = S.tag, S !== 5 && S !== 26 && S !== 27 || v === null || y === null || (S = ki(m, y), S != null && g.push(Ui(m, S, v))), E) break;
                            m = m.return
                        }
                        0 < g.length && (c = new p(c, b, null, a, d), h.push({
                            event: c,
                            listeners: g
                        }))
                    }
                }
                if ((e & 7) === 0) {
                    t: {
                        if (c = t === "mouseover" || t === "pointerover", p = t === "mouseout" || t === "pointerout", c && a !== dr && (b = a.relatedTarget || a.fromElement) && (on(b) || b[Hn])) break t;
                        if ((p || c) && (c = d.window === d ? d : (c = d.ownerDocument) ? c.defaultView || c.parentWindow : window, p ? (b = a.relatedTarget || a.toElement, p = o, b = b ? on(b) : null, b !== null && (E = Hi(b), g = b.tag, b !== E || g !== 5 && g !== 27 && g !== 6) && (b = null)) : (p = null, b = o), p !== b)) {
                            if (g = Qc, S = "onMouseLeave", y = "onMouseEnter", m = "mouse", (t === "pointerout" || t === "pointerover") && (g = Zc, S = "onPointerLeave", y = "onPointerEnter", m = "pointer"), E = p == null ? c : si(p), v = b == null ? c : si(b), c = new g(S, m + "leave", p, a, d), c.target = E, c.relatedTarget = v, S = null, on(d) === o && (g = new g(y, m + "enter", b, a, d), g.target = v, g.relatedTarget = E, S = g), E = S, p && b) e: {
                                for (g = av, y = p, m = b, v = 0, S = y; S; S = g(S)) v++;S = 0;
                                for (var A = m; A; A = g(A)) S++;
                                for (; 0 < v - S;) y = g(y),
                                v--;
                                for (; 0 < S - v;) m = g(m),
                                S--;
                                for (; v--;) {
                                    if (y === m || m !== null && y === m.alternate) {
                                        g = y;
                                        break e
                                    }
                                    y = g(y), m = g(m)
                                }
                                g = null
                            }
                            else g = null;
                            p !== null && Lf(h, c, p, g, !1), b !== null && E !== null && Lf(h, E, b, g, !0)
                        }
                    }
                    t: {
                        if (c = o ? si(o) : window, p = c.nodeName && c.nodeName.toLowerCase(), p === "select" || p === "input" && c.type === "file") var x = Pc;
                        else if (Fc(c))
                            if (_d) x = py;
                            else {
                                x = hy;
                                var M = dy
                            }
                        else p = c.nodeName,
                        !p || p.toLowerCase() !== "input" || c.type !== "checkbox" && c.type !== "radio" ? o && eo(o.elementType) && (x = Pc) : x = my;
                        if (x && (x = x(t, o))) {
                            Ud(h, x, a, d);
                            break t
                        }
                        M && M(t, c, o),
                        t === "focusout" && o && c.type === "number" && o.memoizedProps.value != null && fr(c, "number", c.value)
                    }
                    switch (M = o ? si(o) : window, t) {
                        case "focusin":
                            (Fc(M) || M.contentEditable === "true") && (dn = M, mr = o, di = null);
                            break;
                        case "focusout":
                            di = mr = dn = null;
                            break;
                        case "mousedown":
                            pr = !0;
                            break;
                        case "contextmenu":
                        case "mouseup":
                        case "dragend":
                            pr = !1, tf(h, a, d);
                            break;
                        case "selectionchange":
                            if (vy) break;
                        case "keydown":
                        case "keyup":
                            tf(h, a, d)
                    }
                    var R;
                    if (lo) t: {
                        switch (t) {
                            case "compositionstart":
                                var z = "onCompositionStart";
                                break t;
                            case "compositionend":
                                z = "onCompositionEnd";
                                break t;
                            case "compositionupdate":
                                z = "onCompositionUpdate";
                                break t
                        }
                        z = void 0
                    }
                    else fn ? Rd(t, a) && (z = "onCompositionEnd") : t === "keydown" && a.keyCode === 229 && (z = "onCompositionStart");z && (Dd && a.locale !== "ko" && (fn || z !== "onCompositionStart" ? z === "onCompositionEnd" && fn && (R = Cd()) : (na = d, no = "value" in na ? na.value : na.textContent, fn = !0)), M = su(o, z), 0 < M.length && (z = new Xc(z, t, null, a, d), h.push({
                        event: z,
                        listeners: M
                    }), R ? z.data = R : (R = Od(a), R !== null && (z.data = R)))),
                    (R = sy ? ry(t, a) : oy(t, a)) && (z = su(o, "onBeforeInput"), 0 < z.length && (M = new Xc("onBeforeInput", "beforeinput", null, a, d), h.push({
                        event: M,
                        listeners: z
                    }), M.data = R)),
                    tv(h, t, o, a, d)
                }
                zm(h, e)
            })
        }

        function Ui(t, e, a) {
            return {
                instance: t,
                listener: e,
                currentTarget: a
            }
        }

        function su(t, e) {
            for (var a = e + "Capture", n = []; t !== null;) {
                var i = t,
                    l = i.stateNode;
                if (i = i.tag, i !== 5 && i !== 26 && i !== 27 || l === null || (i = ki(t, a), i != null && n.unshift(Ui(t, i, l)), i = ki(t, e), i != null && n.push(Ui(t, i, l))), t.tag === 3) return n;
                t = t.return
            }
            return []
        }

        function av(t) {
            if (t === null) return null;
            do t = t.return; while (t && t.tag !== 5 && t.tag !== 27);
            return t || null
        }

        function Lf(t, e, a, n, i) {
            for (var l = e._reactName, u = []; a !== null && a !== n;) {
                var s = a,
                    r = s.alternate,
                    o = s.stateNode;
                if (s = s.tag, r !== null && r === n) break;
                s !== 5 && s !== 26 && s !== 27 || o === null || (r = o, i ? (o = ki(a, l), o != null && u.unshift(Ui(a, o, r))) : i || (o = ki(a, l), o != null && u.push(Ui(a, o, r)))), a = a.return
            }
            u.length !== 0 && t.push({
                event: e,
                listeners: u
            })
        }
        var nv = /\r\n?/g,
            iv = /\u0000|\uFFFD/g;

        function Gf(t) {
            return (typeof t == "string" ? t : "" + t).replace(nv, `
`).replace(iv, "")
        }

        function Dm(t, e) {
            return e = Gf(e), Gf(t) === e
        }

        function Q(t, e, a, n, i, l) {
            switch (a) {
                case "children":
                    typeof n == "string" ? e === "body" || e === "textarea" && n === "" || zn(t, n) : (typeof n == "number" || typeof n == "bigint") && e !== "body" && zn(t, "" + n);
                    break;
                case "className":
                    cl(t, "class", n);
                    break;
                case "tabIndex":
                    cl(t, "tabindex", n);
                    break;
                case "dir":
                case "role":
                case "viewBox":
                case "width":
                case "height":
                    cl(t, a, n);
                    break;
                case "style":
                    wd(t, n, l);
                    break;
                case "data":
                    if (e !== "object") {
                        cl(t, "data", n);
                        break
                    }
                case "src":
                case "href":
                    if (n === "" && (e !== "a" || a !== "href")) {
                        t.removeAttribute(a);
                        break
                    }
                    if (n == null || typeof n == "function" || typeof n == "symbol" || typeof n == "boolean") {
                        t.removeAttribute(a);
                        break
                    }
                    n = Al("" + n), t.setAttribute(a, n);
                    break;
                case "action":
                case "formAction":
                    if (typeof n == "function") {
                        t.setAttribute(a, "javascript:throw new Error('A React form was unexpectedly submitted. If you called form.submit() manually, consider using form.requestSubmit() instead. If you\\'re trying to use event.stopPropagation() in a submit event handler, consider also calling event.preventDefault().')");
                        break
                    } else typeof l == "function" && (a === "formAction" ? (e !== "input" && Q(t, e, "name", i.name, i, null), Q(t, e, "formEncType", i.formEncType, i, null), Q(t, e, "formMethod", i.formMethod, i, null), Q(t, e, "formTarget", i.formTarget, i, null)) : (Q(t, e, "encType", i.encType, i, null), Q(t, e, "method", i.method, i, null), Q(t, e, "target", i.target, i, null)));
                    if (n == null || typeof n == "symbol" || typeof n == "boolean") {
                        t.removeAttribute(a);
                        break
                    }
                    n = Al("" + n), t.setAttribute(a, n);
                    break;
                case "onClick":
                    n != null && (t.onclick = Ne);
                    break;
                case "onScroll":
                    n != null && N("scroll", t);
                    break;
                case "onScrollEnd":
                    n != null && N("scrollend", t);
                    break;
                case "dangerouslySetInnerHTML":
                    if (n != null) {
                        if (typeof n != "object" || !("__html" in n)) throw Error(T(61));
                        if (a = n.__html, a != null) {
                            if (i.children != null) throw Error(T(60));
                            t.innerHTML = a
                        }
                    }
                    break;
                case "multiple":
                    t.multiple = n && typeof n != "function" && typeof n != "symbol";
                    break;
                case "muted":
                    t.muted = n && typeof n != "function" && typeof n != "symbol";
                    break;
                case "suppressContentEditableWarning":
                case "suppressHydrationWarning":
                case "defaultValue":
                case "defaultChecked":
                case "innerHTML":
                case "ref":
                    break;
                case "autoFocus":
                    break;
                case "xlinkHref":
                    if (n == null || typeof n == "function" || typeof n == "boolean" || typeof n == "symbol") {
                        t.removeAttribute("xlink:href");
                        break
                    }
                    a = Al("" + n), t.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", a);
                    break;
                case "contentEditable":
                case "spellCheck":
                case "draggable":
                case "value":
                case "autoReverse":
                case "externalResourcesRequired":
                case "focusable":
                case "preserveAlpha":
                    n != null && typeof n != "function" && typeof n != "symbol" ? t.setAttribute(a, "" + n) : t.removeAttribute(a);
                    break;
                case "inert":
                case "allowFullScreen":
                case "async":
                case "autoPlay":
                case "controls":
                case "default":
                case "defer":
                case "disabled":
                case "disablePictureInPicture":
                case "disableRemotePlayback":
                case "formNoValidate":
                case "hidden":
                case "loop":
                case "noModule":
                case "noValidate":
                case "open":
                case "playsInline":
                case "readOnly":
                case "required":
                case "reversed":
                case "scoped":
                case "seamless":
                case "itemScope":
                    n && typeof n != "function" && typeof n != "symbol" ? t.setAttribute(a, "") : t.removeAttribute(a);
                    break;
                case "capture":
                case "download":
                    n === !0 ? t.setAttribute(a, "") : n !== !1 && n != null && typeof n != "function" && typeof n != "symbol" ? t.setAttribute(a, n) : t.removeAttribute(a);
                    break;
                case "cols":
                case "rows":
                case "size":
                case "span":
                    n != null && typeof n != "function" && typeof n != "symbol" && !isNaN(n) && 1 <= n ? t.setAttribute(a, n) : t.removeAttribute(a);
                    break;
                case "rowSpan":
                case "start":
                    n == null || typeof n == "function" || typeof n == "symbol" || isNaN(n) ? t.removeAttribute(a) : t.setAttribute(a, n);
                    break;
                case "popover":
                    N("beforetoggle", t), N("toggle", t), kl(t, "popover", n);
                    break;
                case "xlinkActuate":
                    ze(t, "http://www.w3.org/1999/xlink", "xlink:actuate", n);
                    break;
                case "xlinkArcrole":
                    ze(t, "http://www.w3.org/1999/xlink", "xlink:arcrole", n);
                    break;
                case "xlinkRole":
                    ze(t, "http://www.w3.org/1999/xlink", "xlink:role", n);
                    break;
                case "xlinkShow":
                    ze(t, "http://www.w3.org/1999/xlink", "xlink:show", n);
                    break;
                case "xlinkTitle":
                    ze(t, "http://www.w3.org/1999/xlink", "xlink:title", n);
                    break;
                case "xlinkType":
                    ze(t, "http://www.w3.org/1999/xlink", "xlink:type", n);
                    break;
                case "xmlBase":
                    ze(t, "http://www.w3.org/XML/1998/namespace", "xml:base", n);
                    break;
                case "xmlLang":
                    ze(t, "http://www.w3.org/XML/1998/namespace", "xml:lang", n);
                    break;
                case "xmlSpace":
                    ze(t, "http://www.w3.org/XML/1998/namespace", "xml:space", n);
                    break;
                case "is":
                    kl(t, "is", n);
                    break;
                case "innerText":
                case "textContent":
                    break;
                default:
                    (!(2 < a.length) || a[0] !== "o" && a[0] !== "O" || a[1] !== "n" && a[1] !== "N") && (a = _0.get(a) || a, kl(t, a, n))
            }
        }

        function Lr(t, e, a, n, i, l) {
            switch (a) {
                case "style":
                    wd(t, n, l);
                    break;
                case "dangerouslySetInnerHTML":
                    if (n != null) {
                        if (typeof n != "object" || !("__html" in n)) throw Error(T(61));
                        if (a = n.__html, a != null) {
                            if (i.children != null) throw Error(T(60));
                            t.innerHTML = a
                        }
                    }
                    break;
                case "children":
                    typeof n == "string" ? zn(t, n) : (typeof n == "number" || typeof n == "bigint") && zn(t, "" + n);
                    break;
                case "onScroll":
                    n != null && N("scroll", t);
                    break;
                case "onScrollEnd":
                    n != null && N("scrollend", t);
                    break;
                case "onClick":
                    n != null && (t.onclick = Ne);
                    break;
                case "suppressContentEditableWarning":
                case "suppressHydrationWarning":
                case "innerHTML":
                case "ref":
                    break;
                case "innerText":
                case "textContent":
                    break;
                default:
                    if (!Td.hasOwnProperty(a)) t: {
                        if (a[0] === "o" && a[1] === "n" && (i = a.endsWith("Capture"), e = a.slice(2, i ? a.length - 7 : void 0), l = t[Yt] || null, l = l != null ? l[a] : null, typeof l == "function" && t.removeEventListener(e, l, i), typeof n == "function")) {
                            typeof l != "function" && l !== null && (a in t ? t[a] = null : t.hasAttribute(a) && t.removeAttribute(a)), t.addEventListener(e, n, i);
                            break t
                        }
                        a in t ? t[a] = n : n === !0 ? t.setAttribute(a, "") : kl(t, a, n)
                    }
            }
        }

        function wt(t, e, a) {
            switch (e) {
                case "div":
                case "span":
                case "svg":
                case "path":
                case "a":
                case "g":
                case "p":
                case "li":
                    break;
                case "img":
                    N("error", t), N("load", t);
                    var n = !1,
                        i = !1,
                        l;
                    for (l in a)
                        if (a.hasOwnProperty(l)) {
                            var u = a[l];
                            if (u != null) switch (l) {
                                case "src":
                                    n = !0;
                                    break;
                                case "srcSet":
                                    i = !0;
                                    break;
                                case "children":
                                case "dangerouslySetInnerHTML":
                                    throw Error(T(137, e));
                                default:
                                    Q(t, e, l, u, a, null)
                            }
                        } i && Q(t, e, "srcSet", a.srcSet, a, null), n && Q(t, e, "src", a.src, a, null);
                    return;
                case "input":
                    N("invalid", t);
                    var s = l = u = i = null,
                        r = null,
                        o = null;
                    for (n in a)
                        if (a.hasOwnProperty(n)) {
                            var d = a[n];
                            if (d != null) switch (n) {
                                case "name":
                                    i = d;
                                    break;
                                case "type":
                                    u = d;
                                    break;
                                case "checked":
                                    r = d;
                                    break;
                                case "defaultChecked":
                                    o = d;
                                    break;
                                case "value":
                                    l = d;
                                    break;
                                case "defaultValue":
                                    s = d;
                                    break;
                                case "children":
                                case "dangerouslySetInnerHTML":
                                    if (d != null) throw Error(T(137, e));
                                    break;
                                default:
                                    Q(t, e, n, d, a, null)
                            }
                        } kd(t, l, s, r, o, u, i, !1);
                    return;
                case "select":
                    N("invalid", t), n = u = l = null;
                    for (i in a)
                        if (a.hasOwnProperty(i) && (s = a[i], s != null)) switch (i) {
                            case "value":
                                l = s;
                                break;
                            case "defaultValue":
                                u = s;
                                break;
                            case "multiple":
                                n = s;
                            default:
                                Q(t, e, i, s, a, null)
                        }
                    e = l, a = u, t.multiple = !!n, e != null ? Sn(t, !!n, e, !1) : a != null && Sn(t, !!n, a, !0);
                    return;
                case "textarea":
                    N("invalid", t), l = i = n = null;
                    for (u in a)
                        if (a.hasOwnProperty(u) && (s = a[u], s != null)) switch (u) {
                            case "value":
                                n = s;
                                break;
                            case "defaultValue":
                                i = s;
                                break;
                            case "children":
                                l = s;
                                break;
                            case "dangerouslySetInnerHTML":
                                if (s != null) throw Error(T(91));
                                break;
                            default:
                                Q(t, e, u, s, a, null)
                        }
                    xd(t, n, i, l);
                    return;
                case "option":
                    for (r in a) a.hasOwnProperty(r) && (n = a[r], n != null) && (r === "selected" ? t.selected = n && typeof n != "function" && typeof n != "symbol" : Q(t, e, r, n, a, null));
                    return;
                case "dialog":
                    N("beforetoggle", t), N("toggle", t), N("cancel", t), N("close", t);
                    break;
                case "iframe":
                case "object":
                    N("load", t);
                    break;
                case "video":
                case "audio":
                    for (n = 0; n < Oi.length; n++) N(Oi[n], t);
                    break;
                case "image":
                    N("error", t), N("load", t);
                    break;
                case "details":
                    N("toggle", t);
                    break;
                case "embed":
                case "source":
                case "link":
                    N("error", t), N("load", t);
                case "area":
                case "base":
                case "br":
                case "col":
                case "hr":
                case "keygen":
                case "meta":
                case "param":
                case "track":
                case "wbr":
                case "menuitem":
                    for (o in a)
                        if (a.hasOwnProperty(o) && (n = a[o], n != null)) switch (o) {
                            case "children":
                            case "dangerouslySetInnerHTML":
                                throw Error(T(137, e));
                            default:
                                Q(t, e, o, n, a, null)
                        }
                    return;
                default:
                    if (eo(e)) {
                        for (d in a) a.hasOwnProperty(d) && (n = a[d], n !== void 0 && Lr(t, e, d, n, a, void 0));
                        return
                    }
            }
            for (s in a) a.hasOwnProperty(s) && (n = a[s], n != null && Q(t, e, s, n, a, null))
        }

        function lv(t, e, a, n) {
            switch (e) {
                case "div":
                case "span":
                case "svg":
                case "path":
                case "a":
                case "g":
                case "p":
                case "li":
                    break;
                case "input":
                    var i = null,
                        l = null,
                        u = null,
                        s = null,
                        r = null,
                        o = null,
                        d = null;
                    for (p in a) {
                        var h = a[p];
                        if (a.hasOwnProperty(p) && h != null) switch (p) {
                            case "checked":
                                break;
                            case "value":
                                break;
                            case "defaultValue":
                                r = h;
                            default:
                                n.hasOwnProperty(p) || Q(t, e, p, null, n, h)
                        }
                    }
                    for (var c in n) {
                        var p = n[c];
                        if (h = a[c], n.hasOwnProperty(c) && (p != null || h != null)) switch (c) {
                            case "type":
                                l = p;
                                break;
                            case "name":
                                i = p;
                                break;
                            case "checked":
                                o = p;
                                break;
                            case "defaultChecked":
                                d = p;
                                break;
                            case "value":
                                u = p;
                                break;
                            case "defaultValue":
                                s = p;
                                break;
                            case "children":
                            case "dangerouslySetInnerHTML":
                                if (p != null) throw Error(T(137, e));
                                break;
                            default:
                                p !== h && Q(t, e, c, p, n, h)
                        }
                    }
                    cr(t, u, s, r, o, d, l, i);
                    return;
                case "select":
                    p = u = s = c = null;
                    for (l in a)
                        if (r = a[l], a.hasOwnProperty(l) && r != null) switch (l) {
                            case "value":
                                break;
                            case "multiple":
                                p = r;
                            default:
                                n.hasOwnProperty(l) || Q(t, e, l, null, n, r)
                        }
                    for (i in n)
                        if (l = n[i], r = a[i], n.hasOwnProperty(i) && (l != null || r != null)) switch (i) {
                            case "value":
                                c = l;
                                break;
                            case "defaultValue":
                                s = l;
                                break;
                            case "multiple":
                                u = l;
                            default:
                                l !== r && Q(t, e, i, l, n, r)
                        }
                    e = s, a = u, n = p, c != null ? Sn(t, !!a, c, !1) : !!n != !!a && (e != null ? Sn(t, !!a, e, !0) : Sn(t, !!a, a ? [] : "", !1));
                    return;
                case "textarea":
                    p = c = null;
                    for (s in a)
                        if (i = a[s], a.hasOwnProperty(s) && i != null && !n.hasOwnProperty(s)) switch (s) {
                            case "value":
                                break;
                            case "children":
                                break;
                            default:
                                Q(t, e, s, null, n, i)
                        }
                    for (u in n)
                        if (i = n[u], l = a[u], n.hasOwnProperty(u) && (i != null || l != null)) switch (u) {
                            case "value":
                                c = i;
                                break;
                            case "defaultValue":
                                p = i;
                                break;
                            case "children":
                                break;
                            case "dangerouslySetInnerHTML":
                                if (i != null) throw Error(T(91));
                                break;
                            default:
                                i !== l && Q(t, e, u, i, n, l)
                        }
                    Ad(t, c, p);
                    return;
                case "option":
                    for (var b in a) c = a[b], a.hasOwnProperty(b) && c != null && !n.hasOwnProperty(b) && (b === "selected" ? t.selected = !1 : Q(t, e, b, null, n, c));
                    for (r in n) c = n[r], p = a[r], n.hasOwnProperty(r) && c !== p && (c != null || p != null) && (r === "selected" ? t.selected = c && typeof c != "function" && typeof c != "symbol" : Q(t, e, r, c, n, p));
                    return;
                case "img":
                case "link":
                case "area":
                case "base":
                case "br":
                case "col":
                case "embed":
                case "hr":
                case "keygen":
                case "meta":
                case "param":
                case "source":
                case "track":
                case "wbr":
                case "menuitem":
                    for (var g in a) c = a[g], a.hasOwnProperty(g) && c != null && !n.hasOwnProperty(g) && Q(t, e, g, null, n, c);
                    for (o in n)
                        if (c = n[o], p = a[o], n.hasOwnProperty(o) && c !== p && (c != null || p != null)) switch (o) {
                            case "children":
                            case "dangerouslySetInnerHTML":
                                if (c != null) throw Error(T(137, e));
                                break;
                            default:
                                Q(t, e, o, c, n, p)
                        }
                    return;
                default:
                    if (eo(e)) {
                        for (var E in a) c = a[E], a.hasOwnProperty(E) && c !== void 0 && !n.hasOwnProperty(E) && Lr(t, e, E, void 0, n, c);
                        for (d in n) c = n[d], p = a[d], !n.hasOwnProperty(d) || c === p || c === void 0 && p === void 0 || Lr(t, e, d, c, n, p);
                        return
                    }
            }
            for (var y in a) c = a[y], a.hasOwnProperty(y) && c != null && !n.hasOwnProperty(y) && Q(t, e, y, null, n, c);
            for (h in n) c = n[h], p = a[h], !n.hasOwnProperty(h) || c === p || c == null && p == null || Q(t, e, h, c, n, p)
        }

        function Yf(t) {
            switch (t) {
                case "css":
                case "script":
                case "font":
                case "img":
                case "image":
                case "input":
                case "link":
                    return !0;
                default:
                    return !1
            }
        }

        function uv() {
            if (typeof performance.getEntriesByType == "function") {
                for (var t = 0, e = 0, a = performance.getEntriesByType("resource"), n = 0; n < a.length; n++) {
                    var i = a[n],
                        l = i.transferSize,
                        u = i.initiatorType,
                        s = i.duration;
                    if (l && s && Yf(u)) {
                        for (u = 0, s = i.responseEnd, n += 1; n < a.length; n++) {
                            var r = a[n],
                                o = r.startTime;
                            if (o > s) break;
                            var d = r.transferSize,
                                h = r.initiatorType;
                            d && Yf(h) && (r = r.responseEnd, u += d * (r < s ? 1 : (s - o) / (r - o)))
                        }
                        if (--n, e += 8 * (l + u) / (i.duration / 1e3), t++, 10 < t) break
                    }
                }
                if (0 < t) return e / t / 1e6
            }
            return navigator.connection && (t = navigator.connection.downlink, typeof t == "number") ? t : 5
        }
        var Gr = null,
            Yr = null;

        function ru(t) {
            return t.nodeType === 9 ? t : t.ownerDocument
        }

        function Vf(t) {
            switch (t) {
                case "http://www.w3.org/2000/svg":
                    return 1;
                case "http://www.w3.org/1998/Math/MathML":
                    return 2;
                default:
                    return 0
            }
        }

        function Rm(t, e) {
            if (t === 0) switch (e) {
                case "svg":
                    return 1;
                case "math":
                    return 2;
                default:
                    return 0
            }
            return t === 1 && e === "foreignObject" ? 0 : t
        }

        function Vr(t, e) {
            return t === "textarea" || t === "noscript" || typeof e.children == "string" || typeof e.children == "number" || typeof e.children == "bigint" || typeof e.dangerouslySetInnerHTML == "object" && e.dangerouslySetInnerHTML !== null && e.dangerouslySetInnerHTML.__html != null
        }
        var Ws = null;

        function sv() {
            var t = window.event;
            return t && t.type === "popstate" ? t === Ws ? !1 : (Ws = t, !0) : (Ws = null, !1)
        }
        var Om = typeof setTimeout == "function" ? setTimeout : void 0,
            rv = typeof clearTimeout == "function" ? clearTimeout : void 0,
            jf = typeof Promise == "function" ? Promise : void 0,
            ov = typeof queueMicrotask == "function" ? queueMicrotask : typeof jf < "u" ? function(t) {
                return jf.resolve(null).then(t).catch(cv)
            } : Om;

        function cv(t) {
            setTimeout(function() {
                throw t
            })
        }

        function Ta(t) {
            return t === "head"
        }

        function Qf(t, e) {
            var a = e,
                n = 0;
            do {
                var i = a.nextSibling;
                if (t.removeChild(a), i && i.nodeType === 8)
                    if (a = i.data, a === "/$" || a === "/&") {
                        if (n === 0) {
                            t.removeChild(i), Nn(e);
                            return
                        }
                        n--
                    } else if (a === "$" || a === "$?" || a === "$~" || a === "$!" || a === "&") n++;
                else if (a === "html") Ei(t.ownerDocument.documentElement);
                else if (a === "head") {
                    a = t.ownerDocument.head, Ei(a);
                    for (var l = a.firstChild; l;) {
                        var u = l.nextSibling,
                            s = l.nodeName;
                        l[Yi] || s === "SCRIPT" || s === "STYLE" || s === "LINK" && l.rel.toLowerCase() === "stylesheet" || a.removeChild(l), l = u
                    }
                } else a === "body" && Ei(t.ownerDocument.body);
                a = i
            } while (a);
            Nn(e)
        }

        function Xf(t, e) {
            var a = t;
            t = 0;
            do {
                var n = a.nextSibling;
                if (a.nodeType === 1 ? e ? (a._stashedDisplay = a.style.display, a.style.display = "none") : (a.style.display = a._stashedDisplay || "", a.getAttribute("style") === "" && a.removeAttribute("style")) : a.nodeType === 3 && (e ? (a._stashedText = a.nodeValue, a.nodeValue = "") : a.nodeValue = a._stashedText || ""), n && n.nodeType === 8)
                    if (a = n.data, a === "/$") {
                        if (t === 0) break;
                        t--
                    } else a !== "$" && a !== "$?" && a !== "$~" && a !== "$!" || t++;
                a = n
            } while (a)
        }

        function jr(t) {
            var e = t.firstChild;
            for (e && e.nodeType === 10 && (e = e.nextSibling); e;) {
                var a = e;
                switch (e = e.nextSibling, a.nodeName) {
                    case "HTML":
                    case "HEAD":
                    case "BODY":
                        jr(a), to(a);
                        continue;
                    case "SCRIPT":
                    case "STYLE":
                        continue;
                    case "LINK":
                        if (a.rel.toLowerCase() === "stylesheet") continue
                }
                t.removeChild(a)
            }
        }

        function fv(t, e, a, n) {
            for (; t.nodeType === 1;) {
                var i = a;
                if (t.nodeName.toLowerCase() !== e.toLowerCase()) {
                    if (!n && (t.nodeName !== "INPUT" || t.type !== "hidden")) break
                } else if (n) {
                    if (!t[Yi]) switch (e) {
                        case "meta":
                            if (!t.hasAttribute("itemprop")) break;
                            return t;
                        case "link":
                            if (l = t.getAttribute("rel"), l === "stylesheet" && t.hasAttribute("data-precedence")) break;
                            if (l !== i.rel || t.getAttribute("href") !== (i.href == null || i.href === "" ? null : i.href) || t.getAttribute("crossorigin") !== (i.crossOrigin == null ? null : i.crossOrigin) || t.getAttribute("title") !== (i.title == null ? null : i.title)) break;
                            return t;
                        case "style":
                            if (t.hasAttribute("data-precedence")) break;
                            return t;
                        case "script":
                            if (l = t.getAttribute("src"), (l !== (i.src == null ? null : i.src) || t.getAttribute("type") !== (i.type == null ? null : i.type) || t.getAttribute("crossorigin") !== (i.crossOrigin == null ? null : i.crossOrigin)) && l && t.hasAttribute("async") && !t.hasAttribute("itemprop")) break;
                            return t;
                        default:
                            return t
                    }
                } else if (e === "input" && t.type === "hidden") {
                    var l = i.name == null ? null : "" + i.name;
                    if (i.type === "hidden" && t.getAttribute("name") === l) return t
                } else return t;
                if (t = ce(t.nextSibling), t === null) break
            }
            return null
        }

        function dv(t, e, a) {
            if (e === "") return null;
            for (; t.nodeType !== 3;)
                if ((t.nodeType !== 1 || t.nodeName !== "INPUT" || t.type !== "hidden") && !a || (t = ce(t.nextSibling), t === null)) return null;
            return t
        }

        function Um(t, e) {
            for (; t.nodeType !== 8;)
                if ((t.nodeType !== 1 || t.nodeName !== "INPUT" || t.type !== "hidden") && !e || (t = ce(t.nextSibling), t === null)) return null;
            return t
        }

        function Qr(t) {
            return t.data === "$?" || t.data === "$~"
        }

        function Xr(t) {
            return t.data === "$!" || t.data === "$?" && t.ownerDocument.readyState !== "loading"
        }

        function hv(t, e) {
            var a = t.ownerDocument;
            if (t.data === "$~") t._reactRetry = e;
            else if (t.data !== "$?" || a.readyState !== "loading") e();
            else {
                var n = function() {
                    e(), a.removeEventListener("DOMContentLoaded", n)
                };
                a.addEventListener("DOMContentLoaded", n), t._reactRetry = n
            }
        }

        function ce(t) {
            for (; t != null; t = t.nextSibling) {
                var e = t.nodeType;
                if (e === 1 || e === 3) break;
                if (e === 8) {
                    if (e = t.data, e === "$" || e === "$!" || e === "$?" || e === "$~" || e === "&" || e === "F!" || e === "F") break;
                    if (e === "/$" || e === "/&") return null
                }
            }
            return t
        }
        var Zr = null;

        function Zf(t) {
            t = t.nextSibling;
            for (var e = 0; t;) {
                if (t.nodeType === 8) {
                    var a = t.data;
                    if (a === "/$" || a === "/&") {
                        if (e === 0) return ce(t.nextSibling);
                        e--
                    } else a !== "$" && a !== "$!" && a !== "$?" && a !== "$~" && a !== "&" || e++
                }
                t = t.nextSibling
            }
            return null
        }

        function Kf(t) {
            t = t.previousSibling;
            for (var e = 0; t;) {
                if (t.nodeType === 8) {
                    var a = t.data;
                    if (a === "$" || a === "$!" || a === "$?" || a === "$~" || a === "&") {
                        if (e === 0) return t;
                        e--
                    } else a !== "/$" && a !== "/&" || e++
                }
                t = t.previousSibling
            }
            return null
        }

        function _m(t, e, a) {
            switch (e = ru(a), t) {
                case "html":
                    if (t = e.documentElement, !t) throw Error(T(452));
                    return t;
                case "head":
                    if (t = e.head, !t) throw Error(T(453));
                    return t;
                case "body":
                    if (t = e.body, !t) throw Error(T(454));
                    return t;
                default:
                    throw Error(T(451))
            }
        }

        function Ei(t) {
            for (var e = t.attributes; e.length;) t.removeAttributeNode(e[0]);
            to(t)
        }
        var fe = new Map,
            Jf = new Set;

        function ou(t) {
            return typeof t.getRootNode == "function" ? t.getRootNode() : t.nodeType === 9 ? t : t.ownerDocument
        }
        var Ze = Y.d;
        Y.d = {
            f: mv,
            r: pv,
            D: yv,
            C: vv,
            L: gv,
            m: bv,
            X: Tv,
            S: Sv,
            M: Ev
        };

        function mv() {
            var t = Ze.f(),
                e = xu();
            return t || e
        }

        function pv(t) {
            var e = qn(t);
            e !== null && e.tag === 5 && e.type === "form" ? wh(e) : Ze.r(t)
        }
        var Vn = typeof document > "u" ? null : document;

        function Bm(t, e, a) {
            var n = Vn;
            if (n && typeof e == "string" && e) {
                var i = ue(e);
                i = 'link[rel="' + t + '"][href="' + i + '"]', typeof a == "string" && (i += '[crossorigin="' + a + '"]'), Jf.has(i) || (Jf.add(i), t = {
                    rel: t,
                    crossOrigin: a,
                    href: e
                }, n.querySelector(i) === null && (e = n.createElement("link"), wt(e, "link", t), bt(e), n.head.appendChild(e)))
            }
        }

        function yv(t) {
            Ze.D(t), Bm("dns-prefetch", t, null)
        }

        function vv(t, e) {
            Ze.C(t, e), Bm("preconnect", t, e)
        }

        function gv(t, e, a) {
            Ze.L(t, e, a);
            var n = Vn;
            if (n && t && e) {
                var i = 'link[rel="preload"][as="' + ue(e) + '"]';
                e === "image" && a && a.imageSrcSet ? (i += '[imagesrcset="' + ue(a.imageSrcSet) + '"]', typeof a.imageSizes == "string" && (i += '[imagesizes="' + ue(a.imageSizes) + '"]')) : i += '[href="' + ue(t) + '"]';
                var l = i;
                switch (e) {
                    case "style":
                        l = Bn(t);
                        break;
                    case "script":
                        l = jn(t)
                }
                fe.has(l) || (t = tt({
                    rel: "preload",
                    href: e === "image" && a && a.imageSrcSet ? void 0 : t,
                    as: e
                }, a), fe.set(l, t), n.querySelector(i) !== null || e === "style" && n.querySelector(Ki(l)) || e === "script" && n.querySelector(Ji(l)) || (e = n.createElement("link"), wt(e, "link", t), bt(e), n.head.appendChild(e)))
            }
        }

        function bv(t, e) {
            Ze.m(t, e);
            var a = Vn;
            if (a && t) {
                var n = e && typeof e.as == "string" ? e.as : "script",
                    i = 'link[rel="modulepreload"][as="' + ue(n) + '"][href="' + ue(t) + '"]',
                    l = i;
                switch (n) {
                    case "audioworklet":
                    case "paintworklet":
                    case "serviceworker":
                    case "sharedworker":
                    case "worker":
                    case "script":
                        l = jn(t)
                }
                if (!fe.has(l) && (t = tt({
                        rel: "modulepreload",
                        href: t
                    }, e), fe.set(l, t), a.querySelector(i) === null)) {
                    switch (n) {
                        case "audioworklet":
                        case "paintworklet":
                        case "serviceworker":
                        case "sharedworker":
                        case "worker":
                        case "script":
                            if (a.querySelector(Ji(l))) return
                    }
                    n = a.createElement("link"), wt(n, "link", t), bt(n), a.head.appendChild(n)
                }
            }
        }

        function Sv(t, e, a) {
            Ze.S(t, e, a);
            var n = Vn;
            if (n && t) {
                var i = bn(n).hoistableStyles,
                    l = Bn(t);
                e = e || "default";
                var u = i.get(l);
                if (!u) {
                    var s = {
                        loading: 0,
                        preload: null
                    };
                    if (u = n.querySelector(Ki(l))) s.loading = 5;
                    else {
                        t = tt({
                            rel: "stylesheet",
                            href: t,
                            "data-precedence": e
                        }, a), (a = fe.get(l)) && Go(t, a);
                        var r = u = n.createElement("link");
                        bt(r), wt(r, "link", t), r._p = new Promise(function(o, d) {
                            r.onload = o, r.onerror = d
                        }), r.addEventListener("load", function() {
                            s.loading |= 1
                        }), r.addEventListener("error", function() {
                            s.loading |= 2
                        }), s.loading |= 4, Bl(u, e, n)
                    }
                    u = {
                        type: "stylesheet",
                        instance: u,
                        count: 1,
                        state: s
                    }, i.set(l, u)
                }
            }
        }

        function Tv(t, e) {
            Ze.X(t, e);
            var a = Vn;
            if (a && t) {
                var n = bn(a).hoistableScripts,
                    i = jn(t),
                    l = n.get(i);
                l || (l = a.querySelector(Ji(i)), l || (t = tt({
                    src: t,
                    async: !0
                }, e), (e = fe.get(i)) && Yo(t, e), l = a.createElement("script"), bt(l), wt(l, "link", t), a.head.appendChild(l)), l = {
                    type: "script",
                    instance: l,
                    count: 1,
                    state: null
                }, n.set(i, l))
            }
        }

        function Ev(t, e) {
            Ze.M(t, e);
            var a = Vn;
            if (a && t) {
                var n = bn(a).hoistableScripts,
                    i = jn(t),
                    l = n.get(i);
                l || (l = a.querySelector(Ji(i)), l || (t = tt({
                    src: t,
                    async: !0,
                    type: "module"
                }, e), (e = fe.get(i)) && Yo(t, e), l = a.createElement("script"), bt(l), wt(l, "link", t), a.head.appendChild(l)), l = {
                    type: "script",
                    instance: l,
                    count: 1,
                    state: null
                }, n.set(i, l))
            }
        }

        function Ff(t, e, a, n) {
            var i = (i = sa.current) ? ou(i) : null;
            if (!i) throw Error(T(446));
            switch (t) {
                case "meta":
                case "title":
                    return null;
                case "style":
                    return typeof a.precedence == "string" && typeof a.href == "string" ? (e = Bn(a.href), a = bn(i).hoistableStyles, n = a.get(e), n || (n = {
                        type: "style",
                        instance: null,
                        count: 0,
                        state: null
                    }, a.set(e, n)), n) : {
                        type: "void",
                        instance: null,
                        count: 0,
                        state: null
                    };
                case "link":
                    if (a.rel === "stylesheet" && typeof a.href == "string" && typeof a.precedence == "string") {
                        t = Bn(a.href);
                        var l = bn(i).hoistableStyles,
                            u = l.get(t);
                        if (u || (i = i.ownerDocument || i, u = {
                                type: "stylesheet",
                                instance: null,
                                count: 0,
                                state: {
                                    loading: 0,
                                    preload: null
                                }
                            }, l.set(t, u), (l = i.querySelector(Ki(t))) && !l._p && (u.instance = l, u.state.loading = 5), fe.has(t) || (a = {
                                rel: "preload",
                                as: "style",
                                href: a.href,
                                crossOrigin: a.crossOrigin,
                                integrity: a.integrity,
                                media: a.media,
                                hrefLang: a.hrefLang,
                                referrerPolicy: a.referrerPolicy
                            }, fe.set(t, a), l || Mv(i, t, a, u.state))), e && n === null) throw Error(T(528, ""));
                        return u
                    }
                    if (e && n !== null) throw Error(T(529, ""));
                    return null;
                case "script":
                    return e = a.async, a = a.src, typeof a == "string" && e && typeof e != "function" && typeof e != "symbol" ? (e = jn(a), a = bn(i).hoistableScripts, n = a.get(e), n || (n = {
                        type: "script",
                        instance: null,
                        count: 0,
                        state: null
                    }, a.set(e, n)), n) : {
                        type: "void",
                        instance: null,
                        count: 0,
                        state: null
                    };
                default:
                    throw Error(T(444, t))
            }
        }

        function Bn(t) {
            return 'href="' + ue(t) + '"'
        }

        function Ki(t) {
            return 'link[rel="stylesheet"][' + t + "]"
        }

        function Nm(t) {
            return tt({}, t, {
                "data-precedence": t.precedence,
                precedence: null
            })
        }

        function Mv(t, e, a, n) {
            t.querySelector('link[rel="preload"][as="style"][' + e + "]") ? n.loading = 1 : (e = t.createElement("link"), n.preload = e, e.addEventListener("load", function() {
                return n.loading |= 1
            }), e.addEventListener("error", function() {
                return n.loading |= 2
            }), wt(e, "link", a), bt(e), t.head.appendChild(e))
        }

        function jn(t) {
            return '[src="' + ue(t) + '"]'
        }

        function Ji(t) {
            return "script[async]" + t
        }

        function Pf(t, e, a) {
            if (e.count++, e.instance === null) switch (e.type) {
                case "style":
                    var n = t.querySelector('style[data-href~="' + ue(a.href) + '"]');
                    if (n) return e.instance = n, bt(n), n;
                    var i = tt({}, a, {
                        "data-href": a.href,
                        "data-precedence": a.precedence,
                        href: null,
                        precedence: null
                    });
                    return n = (t.ownerDocument || t).createElement("style"), bt(n), wt(n, "style", i), Bl(n, a.precedence, t), e.instance = n;
                case "stylesheet":
                    i = Bn(a.href);
                    var l = t.querySelector(Ki(i));
                    if (l) return e.state.loading |= 4, e.instance = l, bt(l), l;
                    n = Nm(a), (i = fe.get(i)) && Go(n, i), l = (t.ownerDocument || t).createElement("link"), bt(l);
                    var u = l;
                    return u._p = new Promise(function(s, r) {
                        u.onload = s, u.onerror = r
                    }), wt(l, "link", n), e.state.loading |= 4, Bl(l, a.precedence, t), e.instance = l;
                case "script":
                    return l = jn(a.src), (i = t.querySelector(Ji(l))) ? (e.instance = i, bt(i), i) : (n = a, (i = fe.get(l)) && (n = tt({}, a), Yo(n, i)), t = t.ownerDocument || t, i = t.createElement("script"), bt(i), wt(i, "link", n), t.head.appendChild(i), e.instance = i);
                case "void":
                    return null;
                default:
                    throw Error(T(443, e.type))
            } else e.type === "stylesheet" && (e.state.loading & 4) === 0 && (n = e.instance, e.state.loading |= 4, Bl(n, a.precedence, t));
            return e.instance
        }

        function Bl(t, e, a) {
            for (var n = a.querySelectorAll('link[rel="stylesheet"][data-precedence],style[data-precedence]'), i = n.length ? n[n.length - 1] : null, l = i, u = 0; u < n.length; u++) {
                var s = n[u];
                if (s.dataset.precedence === e) l = s;
                else if (l !== i) break
            }
            l ? l.parentNode.insertBefore(t, l.nextSibling) : (e = a.nodeType === 9 ? a.head : a, e.insertBefore(t, e.firstChild))
        }

        function Go(t, e) {
            t.crossOrigin == null && (t.crossOrigin = e.crossOrigin), t.referrerPolicy == null && (t.referrerPolicy = e.referrerPolicy), t.title == null && (t.title = e.title)
        }

        function Yo(t, e) {
            t.crossOrigin == null && (t.crossOrigin = e.crossOrigin), t.referrerPolicy == null && (t.referrerPolicy = e.referrerPolicy), t.integrity == null && (t.integrity = e.integrity)
        }
        var Nl = null;

        function $f(t, e, a) {
            if (Nl === null) {
                var n = new Map,
                    i = Nl = new Map;
                i.set(a, n)
            } else i = Nl, n = i.get(a), n || (n = new Map, i.set(a, n));
            if (n.has(t)) return n;
            for (n.set(t, null), a = a.getElementsByTagName(t), i = 0; i < a.length; i++) {
                var l = a[i];
                if (!(l[Yi] || l[kt] || t === "link" && l.getAttribute("rel") === "stylesheet") && l.namespaceURI !== "http://www.w3.org/2000/svg") {
                    var u = l.getAttribute(e) || "";
                    u = t + u;
                    var s = n.get(u);
                    s ? s.push(l) : n.set(u, [l])
                }
            }
            return n
        }

        function Wf(t, e, a) {
            t = t.ownerDocument || t, t.head.insertBefore(a, e === "title" ? t.querySelector("head > title") : null)
        }

        function kv(t, e, a) {
            if (a === 1 || e.itemProp != null) return !1;
            switch (t) {
                case "meta":
                case "title":
                    return !0;
                case "style":
                    if (typeof e.precedence != "string" || typeof e.href != "string" || e.href === "") break;
                    return !0;
                case "link":
                    if (typeof e.rel != "string" || typeof e.href != "string" || e.href === "" || e.onLoad || e.onError) break;
                    return e.rel === "stylesheet" ? (t = e.disabled, typeof e.precedence == "string" && t == null) : !0;
                case "script":
                    if (e.async && typeof e.async != "function" && typeof e.async != "symbol" && !e.onLoad && !e.onError && e.src && typeof e.src == "string") return !0
            }
            return !1
        }

        function Hm(t) {
            return !(t.type === "stylesheet" && (t.state.loading & 3) === 0)
        }

        function Av(t, e, a, n) {
            if (a.type === "stylesheet" && (typeof n.media != "string" || matchMedia(n.media).matches !== !1) && (a.state.loading & 4) === 0) {
                if (a.instance === null) {
                    var i = Bn(n.href),
                        l = e.querySelector(Ki(i));
                    if (l) {
                        e = l._p, e !== null && typeof e == "object" && typeof e.then == "function" && (t.count++, t = cu.bind(t), e.then(t, t)), a.state.loading |= 4, a.instance = l, bt(l);
                        return
                    }
                    l = e.ownerDocument || e, n = Nm(n), (i = fe.get(i)) && Go(n, i), l = l.createElement("link"), bt(l);
                    var u = l;
                    u._p = new Promise(function(s, r) {
                        u.onload = s, u.onerror = r
                    }), wt(l, "link", n), a.instance = l
                }
                t.stylesheets === null && (t.stylesheets = new Map), t.stylesheets.set(a, e), (e = a.state.preload) && (a.state.loading & 3) === 0 && (t.count++, a = cu.bind(t), e.addEventListener("load", a), e.addEventListener("error", a))
            }
        }
        var Is = 0;

        function xv(t, e) {
            return t.stylesheets && t.count === 0 && Hl(t, t.stylesheets), 0 < t.count || 0 < t.imgCount ? function(a) {
                var n = setTimeout(function() {
                    if (t.stylesheets && Hl(t, t.stylesheets), t.unsuspend) {
                        var l = t.unsuspend;
                        t.unsuspend = null, l()
                    }
                }, 6e4 + e);
                0 < t.imgBytes && Is === 0 && (Is = 62500 * uv());
                var i = setTimeout(function() {
                    if (t.waitingForImages = !1, t.count === 0 && (t.stylesheets && Hl(t, t.stylesheets), t.unsuspend)) {
                        var l = t.unsuspend;
                        t.unsuspend = null, l()
                    }
                }, (t.imgBytes > Is ? 50 : 800) + e);
                return t.unsuspend = a,
                    function() {
                        t.unsuspend = null, clearTimeout(n), clearTimeout(i)
                    }
            } : null
        }

        function cu() {
            if (this.count--, this.count === 0 && (this.imgCount === 0 || !this.waitingForImages)) {
                if (this.stylesheets) Hl(this, this.stylesheets);
                else if (this.unsuspend) {
                    var t = this.unsuspend;
                    this.unsuspend = null, t()
                }
            }
        }
        var fu = null;

        function Hl(t, e) {
            t.stylesheets = null, t.unsuspend !== null && (t.count++, fu = new Map, e.forEach(wv, t), fu = null, cu.call(t))
        }

        function wv(t, e) {
            if (!(e.state.loading & 4)) {
                var a = fu.get(t);
                if (a) var n = a.get(null);
                else {
                    a = new Map, fu.set(t, a);
                    for (var i = t.querySelectorAll("link[data-precedence],style[data-precedence]"), l = 0; l < i.length; l++) {
                        var u = i[l];
                        (u.nodeName === "LINK" || u.getAttribute("media") !== "not all") && (a.set(u.dataset.precedence, u), n = u)
                    }
                    n && a.set(null, n)
                }
                i = e.instance, u = i.getAttribute("data-precedence"), l = a.get(u) || n, l === n && a.set(null, i), a.set(u, i), this.count++, n = cu.bind(this), i.addEventListener("load", n), i.addEventListener("error", n), l ? l.parentNode.insertBefore(i, l.nextSibling) : (t = t.nodeType === 9 ? t.head : t, t.insertBefore(i, t.firstChild)), e.state.loading |= 4
            }
        }
        var _i = {
            $$typeof: Be,
            Provider: null,
            Consumer: null,
            _currentValue: _a,
            _currentValue2: _a,
            _threadCount: 0
        };

        function zv(t, e, a, n, i, l, u, s, r) {
            this.tag = 1, this.containerInfo = t, this.pingCache = this.current = this.pendingChildren = null, this.timeoutHandle = -1, this.callbackNode = this.next = this.pendingContext = this.context = this.cancelPendingCommit = null, this.callbackPriority = 0, this.expirationTimes = As(-1), this.entangledLanes = this.shellSuspendCounter = this.errorRecoveryDisabledLanes = this.expiredLanes = this.warmLanes = this.pingedLanes = this.suspendedLanes = this.pendingLanes = 0, this.entanglements = As(0), this.hiddenUpdates = As(null), this.identifierPrefix = n, this.onUncaughtError = i, this.onCaughtError = l, this.onRecoverableError = u, this.pooledCache = null, this.pooledCacheLanes = 0, this.formState = r, this.incompleteTransitions = new Map
        }

        function qm(t, e, a, n, i, l, u, s, r, o, d, h) {
            return t = new zv(t, e, a, u, r, o, d, h, s), e = 1, l === !0 && (e |= 24), l = Xt(3, null, null, e), t.current = l, l.stateNode = t, e = ho(), e.refCount++, t.pooledCache = e, e.refCount++, l.memoizedState = {
                element: n,
                isDehydrated: a,
                cache: e
            }, yo(l), t
        }

        function Lm(t) {
            return t ? (t = pn, t) : pn
        }

        function Gm(t, e, a, n, i, l) {
            i = Lm(i), n.context === null ? n.context = i : n.pendingContext = i, n = oa(e), n.payload = {
                element: a
            }, l = l === void 0 ? null : l, l !== null && (n.callback = l), a = ca(t, n, e), a !== null && (Gt(a, t, e), mi(a, t, e))
        }

        function If(t, e) {
            if (t = t.memoizedState, t !== null && t.dehydrated !== null) {
                var a = t.retryLane;
                t.retryLane = a !== 0 && a < e ? a : e
            }
        }

        function Vo(t, e) {
            If(t, e), (t = t.alternate) && If(t, e)
        }

        function Ym(t) {
            if (t.tag === 13 || t.tag === 31) {
                var e = Ka(t, 67108864);
                e !== null && Gt(e, t, 67108864), Vo(t, 67108864)
            }
        }

        function td(t) {
            if (t.tag === 13 || t.tag === 31) {
                var e = Pt();
                e = Wr(e);
                var a = Ka(t, e);
                a !== null && Gt(a, t, e), Vo(t, e)
            }
        }
        var du = !0;

        function Cv(t, e, a, n) {
            var i = D.T;
            D.T = null;
            var l = Y.p;
            try {
                Y.p = 2, jo(t, e, a, n)
            } finally {
                Y.p = l, D.T = i
            }
        }

        function Dv(t, e, a, n) {
            var i = D.T;
            D.T = null;
            var l = Y.p;
            try {
                Y.p = 8, jo(t, e, a, n)
            } finally {
                Y.p = l, D.T = i
            }
        }

        function jo(t, e, a, n) {
            if (du) {
                var i = Kr(n);
                if (i === null) $s(t, e, n, hu, a), ed(t, n);
                else if (Ov(i, t, e, a, n)) n.stopPropagation();
                else if (ed(t, n), e & 4 && -1 < Rv.indexOf(t)) {
                    for (; i !== null;) {
                        var l = qn(i);
                        if (l !== null) switch (l.tag) {
                            case 3:
                                if (l = l.stateNode, l.current.memoizedState.isDehydrated) {
                                    var u = Ra(l.pendingLanes);
                                    if (u !== 0) {
                                        var s = l;
                                        for (s.pendingLanes |= 2, s.entangledLanes |= 2; u;) {
                                            var r = 1 << 31 - Ft(u);
                                            s.entanglements[1] |= r, u &= ~r
                                        }
                                        ke(l), (G & 6) === 0 && (au = Kt() + 500, Zi(0, !1))
                                    }
                                }
                                break;
                            case 31:
                            case 13:
                                s = Ka(l, 2), s !== null && Gt(s, l, 2), xu(), Vo(l, 2)
                        }
                        if (l = Kr(n), l === null && $s(t, e, n, hu, a), l === i) break;
                        i = l
                    }
                    i !== null && n.stopPropagation()
                } else $s(t, e, n, null, a)
            }
        }

        function Kr(t) {
            return t = ao(t), Qo(t)
        }
        var hu = null;

        function Qo(t) {
            if (hu = null, t = on(t), t !== null) {
                var e = Hi(t);
                if (e === null) t = null;
                else {
                    var a = e.tag;
                    if (a === 13) {
                        if (t = sd(e), t !== null) return t;
                        t = null
                    } else if (a === 31) {
                        if (t = rd(e), t !== null) return t;
                        t = null
                    } else if (a === 3) {
                        if (e.stateNode.current.memoizedState.isDehydrated) return e.tag === 3 ? e.stateNode.containerInfo : null;
                        t = null
                    } else e !== t && (t = null)
                }
            }
            return hu = t, null
        }

        function Vm(t) {
            switch (t) {
                case "beforetoggle":
                case "cancel":
                case "click":
                case "close":
                case "contextmenu":
                case "copy":
                case "cut":
                case "auxclick":
                case "dblclick":
                case "dragend":
                case "dragstart":
                case "drop":
                case "focusin":
                case "focusout":
                case "input":
                case "invalid":
                case "keydown":
                case "keypress":
                case "keyup":
                case "mousedown":
                case "mouseup":
                case "paste":
                case "pause":
                case "play":
                case "pointercancel":
                case "pointerdown":
                case "pointerup":
                case "ratechange":
                case "reset":
                case "resize":
                case "seeked":
                case "submit":
                case "toggle":
                case "touchcancel":
                case "touchend":
                case "touchstart":
                case "volumechange":
                case "change":
                case "selectionchange":
                case "textInput":
                case "compositionstart":
                case "compositionend":
                case "compositionupdate":
                case "beforeblur":
                case "afterblur":
                case "beforeinput":
                case "blur":
                case "fullscreenchange":
                case "focus":
                case "hashchange":
                case "popstate":
                case "select":
                case "selectstart":
                    return 2;
                case "drag":
                case "dragenter":
                case "dragexit":
                case "dragleave":
                case "dragover":
                case "mousemove":
                case "mouseout":
                case "mouseover":
                case "pointermove":
                case "pointerout":
                case "pointerover":
                case "scroll":
                case "touchmove":
                case "wheel":
                case "mouseenter":
                case "mouseleave":
                case "pointerenter":
                case "pointerleave":
                    return 8;
                case "message":
                    switch (g0()) {
                        case dd:
                            return 2;
                        case hd:
                            return 8;
                        case Vl:
                        case b0:
                            return 32;
                        case md:
                            return 268435456;
                        default:
                            return 32
                    }
                default:
                    return 32
            }
        }
        var Jr = !1,
            ha = null,
            ma = null,
            pa = null,
            Bi = new Map,
            Ni = new Map,
            ea = [],
            Rv = "mousedown mouseup touchcancel touchend touchstart auxclick dblclick pointercancel pointerdown pointerup dragend dragstart drop compositionend compositionstart keydown keypress keyup input textInput copy cut paste click change contextmenu reset".split(" ");

        function ed(t, e) {
            switch (t) {
                case "focusin":
                case "focusout":
                    ha = null;
                    break;
                case "dragenter":
                case "dragleave":
                    ma = null;
                    break;
                case "mouseover":
                case "mouseout":
                    pa = null;
                    break;
                case "pointerover":
                case "pointerout":
                    Bi.delete(e.pointerId);
                    break;
                case "gotpointercapture":
                case "lostpointercapture":
                    Ni.delete(e.pointerId)
            }
        }

        function ni(t, e, a, n, i, l) {
            return t === null || t.nativeEvent !== l ? (t = {
                blockedOn: e,
                domEventName: a,
                eventSystemFlags: n,
                nativeEvent: l,
                targetContainers: [i]
            }, e !== null && (e = qn(e), e !== null && Ym(e)), t) : (t.eventSystemFlags |= n, e = t.targetContainers, i !== null && e.indexOf(i) === -1 && e.push(i), t)
        }

        function Ov(t, e, a, n, i) {
            switch (e) {
                case "focusin":
                    return ha = ni(ha, t, e, a, n, i), !0;
                case "dragenter":
                    return ma = ni(ma, t, e, a, n, i), !0;
                case "mouseover":
                    return pa = ni(pa, t, e, a, n, i), !0;
                case "pointerover":
                    var l = i.pointerId;
                    return Bi.set(l, ni(Bi.get(l) || null, t, e, a, n, i)), !0;
                case "gotpointercapture":
                    return l = i.pointerId, Ni.set(l, ni(Ni.get(l) || null, t, e, a, n, i)), !0
            }
            return !1
        }

        function jm(t) {
            var e = on(t.target);
            if (e !== null) {
                var a = Hi(e);
                if (a !== null) {
                    if (e = a.tag, e === 13) {
                        if (e = sd(a), e !== null) {
                            t.blockedOn = e, Hc(t.priority, function() {
                                td(a)
                            });
                            return
                        }
                    } else if (e === 31) {
                        if (e = rd(a), e !== null) {
                            t.blockedOn = e, Hc(t.priority, function() {
                                td(a)
                            });
                            return
                        }
                    } else if (e === 3 && a.stateNode.current.memoizedState.isDehydrated) {
                        t.blockedOn = a.tag === 3 ? a.stateNode.containerInfo : null;
                        return
                    }
                }
            }
            t.blockedOn = null
        }

        function ql(t) {
            if (t.blockedOn !== null) return !1;
            for (var e = t.targetContainers; 0 < e.length;) {
                var a = Kr(t.nativeEvent);
                if (a === null) {
                    a = t.nativeEvent;
                    var n = new a.constructor(a.type, a);
                    dr = n, a.target.dispatchEvent(n), dr = null
                } else return e = qn(a), e !== null && Ym(e), t.blockedOn = a, !1;
                e.shift()
            }
            return !0
        }

        function ad(t, e, a) {
            ql(t) && a.delete(e)
        }

        function Uv() {
            Jr = !1, ha !== null && ql(ha) && (ha = null), ma !== null && ql(ma) && (ma = null), pa !== null && ql(pa) && (pa = null), Bi.forEach(ad), Ni.forEach(ad)
        }

        function El(t, e) {
            t.blockedOn === e && (t.blockedOn = null, Jr || (Jr = !0, vt.unstable_scheduleCallback(vt.unstable_NormalPriority, Uv)))
        }
        var Ml = null;

        function nd(t) {
            Ml !== t && (Ml = t, vt.unstable_scheduleCallback(vt.unstable_NormalPriority, function() {
                Ml === t && (Ml = null);
                for (var e = 0; e < t.length; e += 3) {
                    var a = t[e],
                        n = t[e + 1],
                        i = t[e + 2];
                    if (typeof n != "function") {
                        if (Qo(n || a) === null) continue;
                        break
                    }
                    var l = qn(a);
                    l !== null && (t.splice(e, 3), e -= 3, zr(l, {
                        pending: !0,
                        data: i,
                        method: a.method,
                        action: n
                    }, n, i))
                }
            }))
        }

        function Nn(t) {
            function e(r) {
                return El(r, t)
            }
            ha !== null && El(ha, t), ma !== null && El(ma, t), pa !== null && El(pa, t), Bi.forEach(e), Ni.forEach(e);
            for (var a = 0; a < ea.length; a++) {
                var n = ea[a];
                n.blockedOn === t && (n.blockedOn = null)
            }
            for (; 0 < ea.length && (a = ea[0], a.blockedOn === null);) jm(a), a.blockedOn === null && ea.shift();
            if (a = (t.ownerDocument || t).$$reactFormReplay, a != null)
                for (n = 0; n < a.length; n += 3) {
                    var i = a[n],
                        l = a[n + 1],
                        u = i[Yt] || null;
                    if (typeof l == "function") u || nd(a);
                    else if (u) {
                        var s = null;
                        if (l && l.hasAttribute("formAction")) {
                            if (i = l, u = l[Yt] || null) s = u.formAction;
                            else if (Qo(i) !== null) continue
                        } else s = u.action;
                        typeof s == "function" ? a[n + 1] = s : (a.splice(n, 3), n -= 3), nd(a)
                    }
                }
        }

        function Qm() {
            function t(l) {
                l.canIntercept && l.info === "react-transition" && l.intercept({
                    handler: function() {
                        return new Promise(function(u) {
                            return i = u
                        })
                    },
                    focusReset: "manual",
                    scroll: "manual"
                })
            }

            function e() {
                i !== null && (i(), i = null), n || setTimeout(a, 20)
            }

            function a() {
                if (!n && !navigation.transition) {
                    var l = navigation.currentEntry;
                    l && l.url != null && navigation.navigate(l.url, {
                        state: l.getState(),
                        info: "react-transition",
                        history: "replace"
                    })
                }
            }
            if (typeof navigation == "object") {
                var n = !1,
                    i = null;
                return navigation.addEventListener("navigate", t), navigation.addEventListener("navigatesuccess", e), navigation.addEventListener("navigateerror", e), setTimeout(a, 100),
                    function() {
                        n = !0, navigation.removeEventListener("navigate", t), navigation.removeEventListener("navigatesuccess", e), navigation.removeEventListener("navigateerror", e), i !== null && (i(), i = null)
                    }
            }
        }

        function Xo(t) {
            this._internalRoot = t
        }
        Cu.prototype.render = Xo.prototype.render = function(t) {
            var e = this._internalRoot;
            if (e === null) throw Error(T(409));
            var a = e.current,
                n = Pt();
            Gm(a, n, t, e, null, null)
        };
        Cu.prototype.unmount = Xo.prototype.unmount = function() {
            var t = this._internalRoot;
            if (t !== null) {
                this._internalRoot = null;
                var e = t.containerInfo;
                Gm(t.current, 2, null, t, null, null), xu(), e[Hn] = null
            }
        };

        function Cu(t) {
            this._internalRoot = t
        }
        Cu.prototype.unstable_scheduleHydration = function(t) {
            if (t) {
                var e = bd();
                t = {
                    blockedOn: null,
                    target: t,
                    priority: e
                };
                for (var a = 0; a < ea.length && e !== 0 && e < ea[a].priority; a++);
                ea.splice(a, 0, t), a === 0 && jm(t)
            }
        };
        var id = ld.version;
        if (id !== "19.2.6") throw Error(T(527, id, "19.2.6"));
        Y.findDOMNode = function(t) {
            var e = t._reactInternals;
            if (e === void 0) throw typeof t.render == "function" ? Error(T(188)) : (t = Object.keys(t).join(","), Error(T(268, t)));
            return t = f0(e), t = t !== null ? od(t) : null, t = t === null ? null : t.stateNode, t
        };
        var _v = {
            bundleType: 0,
            version: "19.2.6",
            rendererPackageName: "react-dom",
            currentDispatcherRef: D,
            reconcilerVersion: "19.2.6"
        };
        if (typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ < "u" && (ii = __REACT_DEVTOOLS_GLOBAL_HOOK__, !ii.isDisabled && ii.supportsFiber)) try {
            qi = ii.inject(_v), Jt = ii
        } catch {}
        var ii;
        Du.createRoot = function(t, e) {
            if (!ud(t)) throw Error(T(299));
            var a = !1,
                n = "",
                i = Bh,
                l = Nh,
                u = Hh;
            return e != null && (e.unstable_strictMode === !0 && (a = !0), e.identifierPrefix !== void 0 && (n = e.identifierPrefix), e.onUncaughtError !== void 0 && (i = e.onUncaughtError), e.onCaughtError !== void 0 && (l = e.onCaughtError), e.onRecoverableError !== void 0 && (u = e.onRecoverableError)), e = qm(t, 1, !1, null, null, a, n, null, i, l, u, Qm), t[Hn] = e.current, Lo(t), new Xo(e)
        };
        Du.hydrateRoot = function(t, e, a) {
            if (!ud(t)) throw Error(T(299));
            var n = !1,
                i = "",
                l = Bh,
                u = Nh,
                s = Hh,
                r = null;
            return a != null && (a.unstable_strictMode === !0 && (n = !0), a.identifierPrefix !== void 0 && (i = a.identifierPrefix), a.onUncaughtError !== void 0 && (l = a.onUncaughtError), a.onCaughtError !== void 0 && (u = a.onCaughtError), a.onRecoverableError !== void 0 && (s = a.onRecoverableError), a.formState !== void 0 && (r = a.formState)), e = qm(t, 1, !0, e, a ?? null, n, i, r, l, u, s, Qm), e.context = Lm(null), a = e.current, n = Pt(), n = Wr(n), i = oa(n), i.callback = null, ca(a, i, n), a = n, e.current.lanes = a, Gi(e, a), ke(e), t[Hn] = e.current, Lo(t), new Cu(e)
        };
        Du.version = "19.2.6"
    });
    var Jm = ve((bg, Km) => {
        "use strict";

        function Zm() {
            if (!(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ > "u" || typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE != "function")) try {
                __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(Zm)
            } catch (t) {
                console.error(t)
            }
        }
        Zm(), Km.exports = Xm()
    });
    var Ep = ve(ns => {
        "use strict";
        var tg = Symbol.for("react.transitional.element"),
            eg = Symbol.for("react.fragment");

        function Tp(t, e, a) {
            var n = null;
            if (a !== void 0 && (n = "" + a), e.key !== void 0 && (n = "" + e.key), "key" in e) {
                a = {};
                for (var i in e) i !== "key" && (a[i] = e[i])
            } else a = e;
            return e = a.ref, {
                $$typeof: tg,
                type: t,
                key: n,
                ref: e !== void 0 ? e : null,
                props: a
            }
        }
        ns.Fragment = eg;
        ns.jsx = Tp;
        ns.jsxs = Tp
    });
    var zt = ve((M1, Mp) => {
        "use strict";
        Mp.exports = Ep()
    });
    var _p = ft(Jm(), 1);
    var it = ft(tn(), 1);
    var Fi = t => t.toString(16).padStart(2, "0"),
        Ko = (t, e) => (t[e] << 24 | t[e + 1] << 16 | t[e + 2] << 8 | t[e + 3]) >>> 0,
        Bv = {
            66: "Baseline",
            77: "Main",
            88: "Extended",
            100: "High",
            110: "High 10",
            122: "High 4:2:2",
            244: "High 4:4:4 Predictive",
            44: "CAVLC 4:4:4"
        },
        Nv = {
            1: "Main",
            2: "Main 10",
            3: "Main Still Picture",
            4: "Range Extensions",
            5: "High Throughput",
            9: "Screen Content"
        },
        Fm = ["4:0:0", "4:2:0", "4:2:2", "4:4:4"];

    function Pm(t) {
        return t.length < 11 || String.fromCharCode(t[0], t[1], t[2], t[3]) !== "nclx" ? null : {
            primaries: t[4] << 8 | t[5],
            transfer: t[6] << 8 | t[7],
            matrix: t[8] << 8 | t[9],
            fullRange: !!(t[10] & 128)
        }
    }

    function Ru(t, e) {
        if (t) {
            if (t.transfer === 16) return t.primaries === 9 ? "HDR10 / PQ (BT.2020)" : "PQ";
            if (t.transfer === 18) return "HLG";
            if (t.primaries === 9 && (e || 8) > 8) return "BT.2020 \u5BBD\u8272\u57DF"
        }
    }

    function $m(t, e, a) {
        let n = t[1],
            i = t[2],
            l = t[3],
            u = 8,
            s = "4:2:0";
        if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134].includes(n)) try {
            let r = 5,
                o = t[r++] & 31;
            for (let h = 0; h < o; h++) r += 2 + (t[r] << 8 | t[r + 1]);
            let d = t[r++];
            for (let h = 0; h < d; h++) r += 2 + (t[r] << 8 | t[r + 1]);
            r + 3 < t.length && (s = Fm[t[r] & 3] || s, u = (t[r + 1] & 7) + 8)
        } catch {}
        return {
            fourcc: e,
            family: "h264",
            codec: `${e==="avc3"?"avc3":"avc1"}.${Fi(n)}${Fi(i)}${Fi(l)}`,
            profile: Bv[n] || String(n),
            level: (l / 10).toFixed(1),
            bitDepth: u,
            chroma: s,
            hdr: Ru(a, u),
            description: t
        }
    }

    function Wm(t, e, a) {
        let n = t[1] >> 6 & 3,
            i = t[1] >> 5 & 1,
            l = t[1] & 31,
            u = Ko(t, 2),
            s = 0;
        for (let b = 0; b < 32; b++) s = (s << 1 | u & 1) >>> 0, u >>>= 1;
        let r = Array.from(t.subarray(6, 12));
        for (; r.length > 1 && r[r.length - 1] === 0;) r.pop();
        let o = t[12],
            d = Fm[t[16] & 3] || "4:2:0",
            h = (t[17] & 7) + 8,
            c = e === "hev1" ? "hev1" : "hvc1",
            p = `${c}.${["","A","B","C"][n]}${l}.${s.toString(16).toUpperCase()}.${i?"H":"L"}${o}.${r.map(b=>b.toString(16).toUpperCase()).join(".")}`;
        return {
            fourcc: e,
            family: "hevc",
            codec: p,
            profile: Nv[l] || `profile ${l}`,
            level: (o / 30).toFixed(1) + (i ? " High tier" : ""),
            bitDepth: h,
            chroma: d,
            hdr: Ru(a, h),
            sampleEntryNote: c === "hvc1" ? "hvc1\uFF08\u53C2\u6570\u96C6\u5728 hvcC \u4E2D\uFF09" : "hev1\uFF08\u53C2\u6570\u96C6\u53EF\u80FD\u5728\u7801\u6D41\u5185\uFF09",
            description: t
        }
    }

    function Im(t, e) {
        let a = t[1] >> 5,
            n = t[1] & 31,
            i = t[2] >> 7 & 1,
            l = t[2] >> 6 & 1,
            u = t[2] >> 5 & 1,
            s = t[2] >> 4 & 1,
            r = t[2] >> 3 & 1,
            o = t[2] >> 2 & 1,
            d = a === 2 && u ? 12 : l ? 10 : 8,
            h = s ? "4:0:0" : r && o ? "4:2:0" : r ? "4:2:2" : "4:4:4";
        return {
            fourcc: "av01",
            family: "av1",
            codec: `av01.${a}.${String(n).padStart(2,"0")}${i?"H":"M"}.${String(d).padStart(2,"0")}`,
            profile: ["Main", "High", "Professional"][a] || String(a),
            level: String(n),
            bitDepth: d,
            chroma: h,
            hdr: Ru(e, d),
            description: t
        }
    }

    function tp(t, e, a) {
        let n = t[4],
            i = t[5],
            l = t[6] >> 4,
            u = t[6] >> 1 & 7,
            s = u === 3 ? "4:4:4" : u === 2 ? "4:2:2" : "4:2:0",
            r = String(n).padStart(2, "0"),
            o = String(i).padStart(2, "0"),
            d = String(l).padStart(2, "0");
        return {
            fourcc: e,
            family: e === "vp08" ? "vp8" : "vp9",
            codec: e === "vp08" ? `vp08.${r}.${o}.${d}` : `vp09.${r}.${o}.${d}`,
            profile: `Profile ${n}`,
            level: o,
            bitDepth: l,
            chroma: s,
            hdr: Ru(a, l),
            description: void 0
        }
    }

    function Zo(t, e) {
        let a = 0;
        for (let n = 0; n < 4; n++) {
            let i = t[e.i++];
            if (a = a << 7 | i & 127, !(i & 128)) break
        }
        return a
    }

    function ep(t) {
        let e = {
                i: 4
            },
            a = 0,
            n = 0,
            i, l = 0;
        try {
            if (t[e.i++] !== 3) return null;
            Zo(t, e), e.i += 2;
            let u = t[e.i++];
            if (u & 128 && (e.i += 2), u & 64 && (e.i += 1 + t[e.i]), u & 32 && (e.i += 2), t[e.i++] !== 4) return null;
            if (Zo(t, e), a = t[e.i], n = Ko(t, e.i + 9), e.i += 13, t[e.i] === 5) {
                e.i++;
                let s = Zo(t, e);
                i = t.slice(e.i, e.i + s), l = i[0] >> 3, l === 31 && (l = 32 + ((i[0] & 7) << 3 | i[1] >> 5))
            }
        } catch {
            return null
        }
        return {
            objectType: a,
            avgBitrate: n,
            asc: i,
            aot: l
        }
    }

    function ap(t) {
        if (!t) return {
            fourcc: "mp4a",
            family: "aac",
            codec: "mp4a.40.2",
            profile: "AAC-LC\uFF08\u672A\u80FD\u89E3\u6790 esds\uFF0C\u6309\u9ED8\u8BA4\u63A8\u65AD\uFF09"
        };
        if (t.objectType === 64 || t.objectType === 102 || t.objectType === 103 || t.objectType === 104) {
            let e = {
                1: "AAC Main",
                2: "AAC-LC",
                3: "AAC SSR",
                4: "AAC LTP",
                5: "HE-AAC (SBR)",
                29: "HE-AAC v2 (PS)",
                42: "xHE-AAC (USAC)"
            };
            return {
                fourcc: "mp4a",
                family: "aac",
                codec: `mp4a.40.${t.aot||2}`,
                profile: e[t.aot] || `AOT ${t.aot}`,
                description: t.asc
            }
        }
        return t.objectType === 107 || t.objectType === 105 ? {
            fourcc: "mp4a",
            family: "mp3",
            codec: "mp3",
            profile: "MPEG-1/2 Layer III"
        } : t.objectType === 221 ? {
            fourcc: "mp4a",
            family: "unknown",
            codec: "mp4a.DD",
            profile: "Vorbis"
        } : {
            fourcc: "mp4a",
            family: "unknown",
            codec: `mp4a.${Fi(t.objectType).toUpperCase()}`,
            profile: `objectType 0x${Fi(t.objectType)}`
        }
    }

    function np(t) {
        let e = t[1],
            a = t[2] << 8 | t[3],
            n = Ko(t, 4),
            i = t[8] << 8 | t[9],
            l = t[10],
            u = l !== 0 ? t.subarray(11) : new Uint8Array(0),
            s = new Uint8Array(19 + u.length);
        return s.set([79, 112, 117, 115, 72, 101, 97, 100, 1, e, a & 255, a >> 8, n & 255, n >> 8 & 255, n >> 16 & 255, n >>> 24 & 255, i & 255, i >> 8, l]), s.set(u, 19), {
            info: {
                fourcc: "Opus",
                family: "opus",
                codec: "opus",
                description: s
            },
            channels: e,
            sampleRate: n || 48e3
        }
    }
    var ip = {
        h264: "H.264 / AVC",
        hevc: "HEVC / H.265",
        av1: "AV1",
        vp9: "VP9",
        vp8: "VP8",
        aac: "AAC",
        opus: "Opus",
        mp3: "MP3",
        ac3: "Dolby AC-3",
        eac3: "Dolby E-AC-3",
        flac: "FLAC",
        vorbis: "Vorbis",
        unknown: "\u672A\u77E5\u7F16\u7801"
    };

    function Uu() {
        let t = globalThis,
            e = t.navigator || {};
        return {
            mediaSource: t.ManagedMediaSource || t.MediaSource || null,
            videoDecoder: t.VideoDecoder || null,
            audioDecoder: t.AudioDecoder || null,
            mediaCapabilities: e.mediaCapabilities || null,
            hasAudioContext: !!(t.AudioContext || t.webkitAudioContext),
            hasCanvas: typeof t.document < "u",
            cores: e.hardwareConcurrency,
            memoryGB: e.deviceMemory,
            userAgent: e.userAgent
        }
    }
    var Jo = t => `${t.kind==="video"?"video":"audio"}/mp4; codecs="${t.codec.codec}"`;
    async function Ou(t, e) {
        try {
            return await t()
        } catch {
            return e
        }
    }
    async function lp(t, e, a = 30) {
        let n = Jo(t),
            i = [],
            l = t.codec.family,
            u = !1,
            s = !1,
            r = null;
        l !== "unknown" ? (u = !!e.mediaSource && await Ou(() => e.mediaSource.isTypeSupported(n), !1), t.kind === "video" ? (e.videoDecoder && (s = !!(await Ou(() => e.videoDecoder.isConfigSupported({
            codec: t.codec.codec,
            codedWidth: t.width,
            codedHeight: t.height,
            description: l === "h264" || l === "hevc" ? t.codec.description : void 0
        }), {
            supported: !1
        })).supported), e.mediaCapabilities && (r = await Ou(() => e.mediaCapabilities.decodingInfo({
            type: "media-source",
            video: {
                contentType: n,
                width: t.width,
                height: t.height,
                bitrate: Math.max(t.bitrate, 1e5),
                framerate: a
            }
        }), null), r && r.supported === !1 && u && (u = !1, i.push("MediaCapabilities \u62A5\u544A\u6B64\u914D\u7F6E\u4E0D\u53D7\u652F\u6301")), r && r.supported && !r.smooth && i.push("MediaCapabilities \u9884\u6D4B\u64AD\u653E\u53EF\u80FD\u4E0D\u6D41\u7545"))) : t.kind === "audio" && e.audioDecoder && (s = !!(await Ou(() => e.audioDecoder.isConfigSupported({
            codec: t.codec.codec,
            sampleRate: t.sampleRate || 44100,
            numberOfChannels: t.channels || 2,
            description: t.codec.description
        }), {
            supported: !1
        })).supported)) : i.push(`\u65E0\u6CD5\u8BC6\u522B\u7684\u7F16\u7801 "${t.codec.fourcc}"`);
        let o = `${ip[l]}${t.codec.profile?" "+t.codec.profile:""}${t.codec.bitDepth&&t.codec.bitDepth>8?" "+t.codec.bitDepth+"-bit":""}`;
        return {
            track: t,
            mime: n,
            mse: u,
            webcodecs: s,
            capability: r,
            label: o,
            notes: i
        }
    }

    function up(t, e) {
        let a = [];
        if (t && !t.mse && !t.webcodecs) {
            let n = t.track.codec,
                i = `\u89C6\u9891\u8F68\u9053 ${t.label}\uFF08${n.codec}\uFF09\uFF1AMSE \u4E0E WebCodecs \u5747\u4E0D\u652F\u6301\u6B64\u914D\u7F6E\u3002`;
            n.family === "hevc" ? i += ` \u8FD9\u662F HEVC/H.265\uFF08${n.sampleEntryNote||n.fourcc}${n.bitDepth?"\uFF0C"+n.bitDepth+"-bit":""}${n.hdr?"\uFF0C"+n.hdr:""}\uFF09\u3002\u662F\u5426\u53EF\u64AD\u653E\u53D6\u51B3\u4E8E\u6D4F\u89C8\u5668\u4E0E\u8BBE\u5907\u7684\u786C\u4EF6\u89E3\u7801\uFF08\u4F8B\u5982 Windows \u9700\u8981 HEVC \u89C6\u9891\u6269\u5C55\u4E14 GPU \u652F\u6301\uFF1BFirefox \u901A\u5E38\u4E0D\u652F\u6301\uFF09\u3002Gitpan \u4E0D\u8F6C\u7801\uFF0C\u4E5F\u4E0D\u4F1A\u628A HEVC \u4F2A\u88C5\u6210 H.264\u2014\u2014\u8BF7\u4E0B\u8F7D\u539F\u6587\u4EF6\uFF0C\u6216\u7528 ffmpeg \u8F6C\u4E3A H.264 \u540E\u91CD\u65B0\u4E0A\u4F20\u3002` : n.family === "av1" ? i += " AV1 \u9700\u8981\u8F83\u65B0\u7684\u6D4F\u89C8\u5668\u4E0E\uFF08\u786C\u4EF6\u6216\u8F6F\u4EF6\uFF09AV1 \u89E3\u7801\u5668\u3002" : n.family === "unknown" && (i += " \u65E0\u6CD5\u8BC6\u522B\u7684\u89C6\u9891\u7F16\u7801\u3002"), a.push(i)
        } else t && !t.mse && t.webcodecs && a.push(`\u89C6\u9891\u8F68\u9053 ${t.label}\uFF1AMSE \u4E0D\u652F\u6301\uFF0C\u4F46 WebCodecs \u80FD\u529B\u68C0\u6D4B\u901A\u8FC7\u3002`);
        return e && !e.mse && !e.webcodecs && a.push(`\u97F3\u9891\u8F68\u9053 ${e.label}\uFF08${e.track.codec.codec}\uFF09\uFF1A\u5F53\u524D\u6D4F\u89C8\u5668\u4E0D\u652F\u6301\u3002`), a
    }
    async function sp(t, e = Uu()) {
        let a = t.tracks.find(E => E.kind === "video") || null,
            n = t.tracks.filter(E => E.kind === "audio"),
            i = a && t.duration && Math.round(a.sampleCount / t.duration) || 30,
            l = a ? await lp(a, e, i) : null,
            u = await Promise.all(n.map(E => lp(E, e))),
            s = !!e.hasAudioContext && !!e.hasCanvas,
            r = E => u.find(E) || null,
            o = [],
            d = {
                backend: null,
                mode: "unsupported",
                reasons: o,
                alternatives: []
            },
            h = r(E => E.mse),
            c = r(E => E.webcodecs),
            p = !!l?.mse && (!n.length || !!h),
            b = !!l?.webcodecs && s && (!n.length || !!c),
            g = E => {
                d.alternatives.includes(E) || d.alternatives.push(E)
            };
        return b ? (d.backend = "webcodecs", d.mode = "full", d.videoTrackId = l.track.id, d.audioTrackId = c?.track.id) : p ? (d.backend = "mse", d.mode = "full", d.videoTrackId = l.track.id, d.audioTrackId = h?.track.id, o.push("当前设备 / 文件无法使用 WebCodecs，已使用 MSE 播放。")) : l?.mse && n.length && !h ? (d.backend = "mse", d.mode = "video-only", d.videoTrackId = l.track.id, o.push("\u97F3\u9891\u7F16\u7801\u4E0D\u53D7\u652F\u6301\uFF1A\u53EA\u80FD\u64AD\u653E\u753B\u9762\uFF08\u65E0\u58F0\u97F3\uFF09\u3002")) : h && (!l || !l.mse && !l.webcodecs) ? (d.backend = "mse", d.mode = l ? "audio-only" : "full", d.audioTrackId = h.track.id) : c && s && (!l || !l.mse && !l.webcodecs) ? (d.backend = "webcodecs", d.mode = l ? "audio-only" : "full", d.audioTrackId = c.track.id) : l && !l.mse && !l.webcodecs && n.length, p && g("mse"), b && g("webcodecs"), d.backend && g(d.backend), d.mode === "audio-only" ? o.push(...up(l, null), "\u5DF2\u5207\u6362\u4E3A\u4EC5\u64AD\u653E\u97F3\u9891\uFF1A\u753B\u9762\u4E0D\u53EF\u7528\uFF0C\u5C01\u9762\u4E0E\u4E0B\u8F7D\u4ECD\u7136\u4FDD\u7559\u3002") : (d.mode === "unsupported" || d.mode === "video-only") && o.push(...up(l, u[0] || null)), l?.capability && l.capability.supported && !l.capability.smooth && o.push("\u63D0\u793A\uFF1A\u8BBE\u5907\u89E3\u7801\u6B64\u89C6\u9891\u53EF\u80FD\u4E0D\u591F\u6D41\u7545\u3002"), !e.mediaSource && !e.videoDecoder && o.push("\u5F53\u524D\u6D4F\u89C8\u5668\u65E2\u6CA1\u6709 MSE \u4E5F\u6CA1\u6709 WebCodecs\u3002"), {
            video: l,
            audio: u.find(E => E.track.id === d.audioTrackId) || u[0] || null,
            audioCandidates: u,
            plan: d,
            env: {
                mse: !!e.mediaSource,
                videoDecoder: !!e.videoDecoder,
                audioDecoder: !!e.audioDecoder,
                mediaCapabilities: !!e.mediaCapabilities,
                cores: e.cores,
                memoryGB: e.memoryGB
            }
        }
    }
    /* MKV / MPEG-TS / 分片 MP4：按需加载 /gp-stream.js（见 src/media/stream.js） */
    var gpStreamLib = null;

    function gpStreamLoad() {
        return window.GPStream ? Promise.resolve() : gpStreamLib || (gpStreamLib = new Promise((ok, bad) => {
            let el = document.createElement("script");
            el.src = "/gp-stream.js?v=@@VERSION@@", el.onload = () => ok(), el.onerror = () => {
                gpStreamLib = null, el.remove(), bad(new k("network-error", "播放扩展组件加载失败，请检查网络后重试", !0))
            }, document.head.appendChild(el)
        }))
    }
    async function gpStreamOpen(cause, loader, session, env) {
        if (!cause || !env.mediaSource || !["container-unsupported", "not-mp4", "fragmented-mp4", "no-tracks", "empty-sample-table"].includes(cause.code)) throw cause;
        await gpStreamLoad();
        return window.GPStream.open({
            cause,
            loader,
            signal: session.signal,
            Base: Zu,
            Queue: Xu,
            Policy: Qu,
            Err: k
        })
    }
    var k = class extends Error {
            constructor(a, n, i = !1, l) {
                super(n);
                f(this, "code");
                f(this, "retriable");
                f(this, "detail");
                this.name = "PlayerError", this.code = a, this.retriable = i, this.detail = l
            }
        },
        Ea = t => !!t && typeof t == "object" && (t.name === "AbortError" || t.code === "aborted");
    var _u = class t {
        constructor() {
            f(this, "count", 0);
            f(this, "dts");
            f(this, "cts");
            f(this, "dur");
            f(this, "size");
            f(this, "off");
            f(this, "sync", null);
            f(this, "syncList", new Int32Array(0));
            f(this, "truncated", !1);
            f(this, "hasNegativeCts", !1)
        }
        static build(e, a, n = 8e6) {
            let i = new t,
                l = e.sampleCount;
            if (l <= 0) throw new k("empty-sample-table", "\u6837\u672C\u8868\u4E3A\u7A7A\uFF1A\u53EF\u80FD\u662F\u5206\u7247 MP4\uFF08fMP4\uFF09\u6216\u6587\u4EF6\u4E0D\u5B8C\u6574");
            if (l > n) throw new k("too-many-samples", `\u6837\u672C\u6570\u91CF ${l} \u8D85\u8FC7\u89E3\u6790\u4E0A\u9650 ${n}`);
            let u = 0;
            for (let h = 0; h < e.stts.length; h += 2) u += e.stts[h];
            if (u < l) throw new k("incomplete-sample-table", `stts \u53EA\u63CF\u8FF0\u4E86 ${u} \u4E2A\u6837\u672C\uFF08stsz \u6709 ${l} \u4E2A\uFF09\uFF1A\u6837\u672C\u8868\u4E0D\u5B8C\u6574`);
            i.dts = new Float64Array(l), i.dur = new Uint32Array(l);
            let s = 0,
                r = 0;
            for (let h = 0; h < e.stts.length && s < l; h += 2) {
                let c = e.stts[h],
                    p = e.stts[h + 1];
                for (let b = 0; b < c && s < l; b++, s++) i.dts[s] = r, i.dur[s] = p, r += p
            }
            if (i.cts = new Int32Array(l), e.ctts) {
                s = 0;
                for (let h = 0; h < e.ctts.length && s < l; h += 2) {
                    let c = e.ctts[h],
                        p = e.ctts[h + 1];
                    for (let b = 0; b < c && s < l; b++, s++) i.cts[s] = p, p < 0 && (i.hasNegativeCts = !0)
                }
            }
            if (i.size = new Uint32Array(l), e.stsz)
                for (s = 0; s < l; s++) i.size[s] = e.stsz[s];
            else i.size.fill(e.stszConst);
            i.off = new Float64Array(l);
            let o = e.chunkOffsets.length,
                d = 0;
            for (let h = 0; h < o && d < l; h++) {
                let c = 0;
                for (; c + 1 < e.stsc.length / 3 && e.stsc[(c + 1) * 3] <= h + 1;) c++;
                let p = e.stsc[c * 3 + 1],
                    b = e.chunkOffsets[h];
                for (let g = 0; g < p && d < l; g++, d++) i.off[d] = b, b += i.size[d]
            }
            for (d < l && (l = d, i.truncated = !0), s = 0; s < l; s++)
                if (i.off[s] + i.size[s] > a) {
                    l = s, i.truncated = !0;
                    break
                } if (l <= 0) throw new k("offset-out-of-range", "\u6837\u672C\u504F\u79FB\u8D85\u51FA\u6587\u4EF6\u5927\u5C0F\uFF0C\u6587\u4EF6\u53EF\u80FD\u4E0A\u4F20\u4E0D\u5B8C\u6574");
            if (i.count = l, e.stss) {
                i.sync = new Uint8Array(l);
                let h = [];
                for (let c = 0; c < e.stss.length; c++) {
                    let p = e.stss[c] - 1;
                    p >= 0 && p < l && (i.sync[p] = 1, h.push(p))
                }
                h.sort((c, p) => c - p), i.syncList = Int32Array.from(h), h.length || (i.sync = null)
            }
            return i
        }
        isSync(e) {
            return this.sync === null || this.sync[e] === 1
        }
        ptsTicks(e) {
            return this.dts[e] + this.cts[e]
        }
        endOffset(e) {
            return this.off[e] + this.size[e]
        }
        indexAtTime(e, a) {
            let n = a.toTicks(e),
                i = 0,
                l = this.count - 1,
                u = 0;
            for (; i <= l;) {
                let s = i + l >> 1;
                this.dts[s] <= n ? (u = s, i = s + 1) : l = s - 1
            }
            return u
        }
        keyframeBefore(e, a) {
            if (this.sync === null) return this.indexAtTime(e, a);
            let n = a.toTicks(e),
                i = this.syncList;
            if (!i.length) return 0;
            let l = 0,
                u = i.length - 1,
                s = 0;
            for (; l <= u;) {
                let r = l + u >> 1;
                this.ptsTicks(i[r]) <= n ? (s = r, l = r + 1) : u = r - 1
            }
            return i[s]
        }
        spanEnd(e, a, n, i) {
            let l = this.dts[e] + a * i.timescale,
                u = e,
                s = 0;
            for (; u < this.count && (u === e || this.dts[u] < l && s + this.size[u] <= n);) s += this.size[u], u++;
            return u
        }
    };
    var Fo = {
            mediaTime: 0,
            delay: 0,
            complex: !1
        },
        Bu = class {
            constructor(e, a = Fo) {
                f(this, "timescale", e);
                f(this, "edit", a)
            }
            toSec(e) {
                return (e - this.edit.mediaTime) / this.timescale + this.edit.delay
            }
            toTicks(e) {
                return Math.round((e - this.edit.delay) * this.timescale) + this.edit.mediaTime
            }
            get timestampOffset() {
                return this.edit.delay - this.edit.mediaTime / this.timescale
            }
            durationSec(e) {
                return e / this.timescale
            }
        };

    function rp(t, e, a, n) {
        let i = t.getUint8(e),
            l = e + 4,
            u = t.getUint32(l);
        l += 4;
        let s = 0,
            r = 0,
            o = !1,
            d = !1;
        for (let h = 0; h < u && l < a; h++) {
            let c, p;
            if (i === 1 ? (c = t.getUint32(l) * 4294967296 + t.getUint32(l + 4), p = t.getInt32(l + 8) * 4294967296 + t.getUint32(l + 12), l += 20) : (c = t.getUint32(l), p = t.getInt32(l + 4), l += 12), p === -1) {
                o || (s += c / (n || 1e3));
                continue
            }
            o ? d = !0 : (r = Math.max(0, p), o = !0)
        }
        return {
            mediaTime: r,
            delay: s,
            complex: d
        }
    }
    var Qn = (t, e) => String.fromCharCode(t.getUint8(e), t.getUint8(e + 1), t.getUint8(e + 2), t.getUint8(e + 3));

    function* Ae(t, e, a) {
        let n = e;
        for (; n + 8 <= a;) {
            let i = t.getUint32(n),
                l = Qn(t, n + 4),
                u = 8;
            if (i === 1) {
                if (n + 16 > a) return;
                i = t.getUint32(n + 8) * 4294967296 + t.getUint32(n + 12), u = 16
            } else i === 0 && (i = a - n);
            if (i < u || n + i > a) {
                i >= u && n + i > a && (yield {
                    type: l,
                    start: n,
                    size: a - n,
                    header: u,
                    end: a
                });
                return
            }
            yield {
                type: l,
                start: n,
                size: i,
                header: u,
                end: n + i
            }, n += i
        }
    }
    var Hv = 32;

    function op(t, e) {
        let a = new DataView(t.buffer, t.byteOffset, t.byteLength),
            n = [...Ae(a, 0, t.byteLength)][0];
        if (!n || n.type !== "moov") throw new k("bad-moov", "moov \u76D2\u5B50\u65E0\u6548");
        let i = 1e3,
            l = 0,
            u = !1,
            s = [];
        for (let r of Ae(a, n.start + n.header, n.end))
            if (r.type === "mvhd") {
                let o = r.start + r.header;
                a.getUint8(o) === 1 ? (i = a.getUint32(o + 20), l = a.getUint32(o + 24) * 4294967296 + a.getUint32(o + 28)) : (i = a.getUint32(o + 12), l = a.getUint32(o + 16))
            } else if (r.type === "mvex") u = !0;
        else if (r.type === "trak" && s.length < Hv) {
            let o = qv(a, t, r, i, e);
            o && s.push(o)
        }
        if (!s.length) throw new k("no-tracks", "\u6587\u4EF6\u4E2D\u6CA1\u6709\u53EF\u89E3\u6790\u7684\u97F3\u89C6\u9891\u8F68\u9053");
        return {
            timescale: i,
            duration: i ? l / i : 0,
            tracks: s,
            fragmented: u
        }
    }

    function rotOf(t) {
        if (!t) return 0;
        let e = t[0] / 65536,
            a = t[1] / 65536;
        if (!isFinite(e) || !isFinite(a) || e === 0 && a === 0) return 0;
        let n = Math.round(Math.atan2(a, e) * 180 / Math.PI / 90) * 90;
        return (n % 360 + 360) % 360
    }

    function qv(t, e, a, n, i) {
        let mx = null;
        let l = 0,
            u = 0,
            s = 0,
            r = 0,
            o = 0,
            d = 0,
            h = 21956,
            c = "",
            p = Fo,
            b = null,
            g = {},
            E = [],
            y = !1;
        for (let z of Ae(t, a.start + a.header, a.end)) {
            let O = z.start + z.header;
            if (z.type === "tkhd") {
                t.getUint8(O) === 1 ? (l = t.getUint32(O + 20), u = t.getUint32(O + 88), s = t.getUint32(O + 92), r = t.getUint16(O + 48) / 256) : (l = t.getUint32(O + 12), u = t.getUint32(O + 76), s = t.getUint32(O + 80), r = t.getUint16(O + 36) / 256);
                let V = t.getUint8(O) === 1 ? 52 : 40;
                mx = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(j => t.getInt32(O + V + j * 4))
            }
            else if (z.type === "edts")
                for (let F of Ae(t, O, z.end)) F.type === "elst" && (p = rp(t, F.start + F.header, F.end, n));
            else if (z.type === "mdia")
                for (let F of Ae(t, O, z.end)) {
                    let Dt = F.start + F.header;
                    if (F.type === "mdhd") t.getUint8(Dt) === 1 ? (o = t.getUint32(Dt + 20), d = t.getUint32(Dt + 24) * 4294967296 + t.getUint32(Dt + 28), h = t.getUint16(Dt + 32)) : (o = t.getUint32(Dt + 12), d = t.getUint32(Dt + 16), h = t.getUint16(Dt + 20));
                    else if (F.type === "hdlr") c = Qn(t, Dt + 8);
                    else if (F.type === "minf") {
                        for (let za of Ae(t, Dt, F.end))
                            if (za.type === "stbl")
                                for (let Rt of Ae(t, za.start + za.header, za.end)) {
                                    let lt = Rt.start + Rt.header,
                                        It = Rt.end - lt >= 8 ? t.getUint32(lt + 4) : 0;
                                    switch (Rt.type) {
                                        case "stsd":
                                            b = Rt;
                                            break;
                                        case "stts":
                                            g.stts = Lv(t, lt + 8, It, Rt.end);
                                            break;
                                        case "ctts": {
                                            let te = t.getUint8(lt),
                                                rt = new Int32Array(Math.min(It, Rt.end - lt - 8 >> 3) * 2);
                                            for (let w = 0; w * 2 < rt.length; w++) {
                                                rt[w * 2] = t.getUint32(lt + 8 + w * 8);
                                                let C = t.getUint32(lt + 12 + w * 8);
                                                rt[w * 2 + 1] = te === 1 ? t.getInt32(lt + 12 + w * 8) : C >= 2147483648 ? C - 4294967296 : C
                                            }
                                            g.ctts = rt;
                                            break
                                        }
                                        case "stsc": {
                                            let te = Math.min(It, (Rt.end - lt - 8) / 12 | 0),
                                                rt = new Uint32Array(te * 3);
                                            for (let w = 0; w < te; w++) rt[w * 3] = t.getUint32(lt + 8 + w * 12), rt[w * 3 + 1] = t.getUint32(lt + 12 + w * 12), rt[w * 3 + 2] = t.getUint32(lt + 16 + w * 12);
                                            g.stsc = rt;
                                            break
                                        }
                                        case "stsz": {
                                            y = !0;
                                            let te = t.getUint32(lt + 4),
                                                rt = t.getUint32(lt + 8);
                                            if (g.stszConst = te, g.sampleCount = rt, !te) {
                                                let w = Math.min(rt, Rt.end - lt - 12 >> 2);
                                                w < rt && E.push(`stsz \u88AB\u622A\u65AD\uFF1A${w}/${rt}`);
                                                let C = new Uint32Array(rt);
                                                for (let de = 0; de < w; de++) C[de] = t.getUint32(lt + 12 + de * 4);
                                                g.stsz = C, w < rt && (g.sampleCount = w)
                                            }
                                            break
                                        }
                                        case "stco":
                                        case "co64": {
                                            let te = Rt.type === "co64",
                                                rt = Math.min(It, (Rt.end - lt - 8) / (te ? 8 : 4) | 0),
                                                w = new Float64Array(rt);
                                            for (let C = 0; C < rt; C++) w[C] = te ? t.getUint32(lt + 8 + C * 8) * 4294967296 + t.getUint32(lt + 12 + C * 8) : t.getUint32(lt + 8 + C * 4);
                                            g.chunkOffsets = w;
                                            break
                                        }
                                        case "stss":
                                            g.stss = Gv(t, lt + 8, It, Rt.end);
                                            break;
                                        case "stz2":
                                            E.push("\u4E0D\u652F\u6301 stz2\uFF08\u7D27\u51D1\u6837\u672C\u5927\u5C0F\uFF09");
                                            break
                                    }
                                }
                    }
                }
        }
        if (!b || !y) return null;
        if (!g.stts || !g.stsc || !g.chunkOffsets) throw new k("incomplete-sample-table", `\u8F68\u9053 ${l} \u7F3A\u5C11 stts / stsc / stco\uFF1A\u6837\u672C\u8868\u4E0D\u5B8C\u6574`);
        let m = new Bu(o || 1e3, p),
            v;
        try {
            v = _u.build({
                stts: g.stts,
                ctts: g.ctts || null,
                cttsSigned: !0,
                stsc: g.stsc,
                stszConst: g.stszConst || 0,
                stsz: g.stsz || null,
                sampleCount: g.sampleCount || 0,
                chunkOffsets: g.chunkOffsets,
                stss: g.stss || null
            }, i)
        } catch (z) {
            if (z instanceof k && z.code === "empty-sample-table") return null;
            throw z
        }
        v.truncated && E.push("\u6837\u672C\u504F\u79FB\u8D85\u51FA\u6587\u4EF6\u5927\u5C0F\uFF1A\u53EA\u80FD\u64AD\u653E\u6587\u4EF6\u4E2D\u5B58\u5728\u7684\u524D\u4E00\u90E8\u5206"), p.complex && E.push("\u7F16\u8F91\u5217\u8868\u5305\u542B\u591A\u4E2A\u7247\u6BB5\uFF1A\u4EC5\u5E94\u7528\u7B2C\u4E00\u4E2A");
        let S = Yv(t, b, c),
            A = c === "vide" ? "video" : c === "soun" ? "audio" : "other",
            x = 0;
        for (let z = 0; z < v.count; z++) x += v.size[z];
        let M = o ? d / o : 0;
        return {
            info: {
                id: l,
                kind: A,
                timescale: o,
                duration: M,
                language: String.fromCharCode((h >> 10 & 31) + 96, (h >> 5 & 31) + 96, (h & 31) + 96),
                width: S.width || u >>> 16,
                height: S.height || s >>> 16,
                channels: S.channels,
                sampleRate: S.sampleRate,
                bitrate: M ? Math.round(x * 8 / M) : 0,
                sampleCount: v.count,
                codec: S.codec,
                rotation: rotOf(mx)
            },
            index: v,
            time: m,
            edit: p,
            stsdRaw: e.slice(b.start, b.end),
            handler: c,
            tkhdWidth: u,
            tkhdHeight: s,
            matrix: mx,
            rotation: rotOf(mx),
            volume: r,
            language: h,
            warnings: E
        }
    }

    function Lv(t, e, a, n) {
        let i = Math.min(a, n - e >> 3),
            l = new Uint32Array(i * 2);
        for (let u = 0; u < i * 2; u++) l[u] = t.getUint32(e + u * 4);
        return l
    }

    function Gv(t, e, a, n) {
        let i = Math.min(a, n - e >> 2),
            l = new Uint32Array(i);
        for (let u = 0; u < i; u++) l[u] = t.getUint32(e + u * 4);
        return l
    }

    function Yv(t, e, a) {
        let n = r => ({
                fourcc: r,
                family: "unknown",
                codec: r
            }),
            i = [...Ae(t, e.start + e.header + 8, e.end)][0];
        if (!i) return {
            codec: n(""),
            width: 0,
            height: 0,
            channels: 0,
            sampleRate: 0
        };
        let l = i.type,
            u = i.start + i.header,
            s = r => new Uint8Array(t.buffer, t.byteOffset + r.start + r.header, r.size - r.header);
        if (a === "vide") {
            let r = t.getUint16(u + 24),
                o = t.getUint16(u + 26),
                d = null,
                h = [...Ae(t, u + 78, i.end)];
            for (let p of h) p.type === "colr" && (d = Pm(s(p)));
            let c = null;
            for (let p of h) p.type === "avcC" ? c = $m(s(p), l, d) : p.type === "hvcC" ? c = Wm(s(p), l, d) : p.type === "av1C" ? c = Im(s(p), d) : p.type === "vpcC" && (c = tp(s(p), l, d));
            return c || (l === "dvh1" || l === "dvhe" ? c = {
                ...n(l),
                family: "hevc",
                profile: "Dolby Vision",
                codec: l
            } : c = n(l)), {
                codec: c,
                width: r,
                height: o,
                channels: 0,
                sampleRate: 0
            }
        }
        if (a === "soun") {
            let r = t.getUint16(u + 8),
                o = t.getUint16(u + 16),
                d = t.getUint32(u + 24) >>> 16,
                h = u + 28;
            r === 1 ? h += 16 : r === 2 && (h += 36);
            let c = n(l),
                p = o;
            for (let b of Ae(t, h, i.end))
                if (b.type === "esds") c = ap(ep(s(b)));
                else if (b.type === "dOps") {
                let g = np(s(b));
                c = g.info, p = g.channels, d = g.sampleRate
            }
            return c.family === "unknown" && (l === "ac-3" ? c = {
                fourcc: l,
                family: "ac3",
                codec: "ac-3"
            } : l === "ec-3" ? c = {
                fourcc: l,
                family: "eac3",
                codec: "ec-3"
            } : l === "fLaC" ? c = {
                fourcc: l,
                family: "flac",
                codec: "flac"
            } : l === ".mp3" ? c = {
                fourcc: l,
                family: "mp3",
                codec: "mp3"
            } : l === "Opus" && (c = {
                fourcc: l,
                family: "opus",
                codec: "opus"
            })), {
                codec: c,
                width: 0,
                height: 0,
                channels: p,
                sampleRate: d
            }
        }
        return {
            codec: n(l),
            width: 0,
            height: 0,
            channels: 0,
            sampleRate: 0
        }
    }
    var MOOV_CACHE = new Map;

function metaHint(t) {
        try {
            let e = JSON.parse(localStorage.getItem("gpm:" + t) || "null");
            return e && e.off >= 0 && e.size > 0 ? e : null
        } catch {
            return null
        }
    }

    function saveHint(t, e) {
        try {
            let a = Object.keys(localStorage).filter(n => n.startsWith("gpm:"));
            a.length > 60 && a.slice(0, 20).forEach(n => localStorage.removeItem(n)), localStorage.setItem("gpm:" + t, JSON.stringify(e))
        } catch {}
    }
    
    var cp = 32 * 1024 * 1024,
        Vv = 64,
        jv = 512 * 1024,
        Nu = class {
            constructor(e) {
                f(this, "loader", e);
                f(this, "info");
                f(this, "moov");
                f(this, "byId", new Map);
                f(this, "warnings", [])
            }
            async init() {
                let fi0 = this.loader.getFileInfo(),
                    e = fi0.size;
                if (e < 16) throw new k("file-too-small", "\u6587\u4EF6\u592A\u5C0F\uFF0C\u4E0D\u662F\u6709\u6548\u7684\u5A92\u4F53\u6587\u4EF6");
                let key = fi0.fileKey, hk = key ? key + ":" + e : "", hint = hk && !this.noHint ? metaHint(hk) : null, cachedMoov = hk ? MOOV_CACHE.get(hk) : null;
                hint && hint.off + hint.size > e && (hint = null);
                // 同一文件再次打开：本会话内直接用缓存的 moov（零网络往返）；跨会话用记住的精确位置，只读 moov 那一段
                if (hint && cachedMoov) {
                    this.moov = op(cachedMoov, e);
                    if (!this.moov.fragmented) return this.finishInit(e, hint.off, hint.size, hint.atEnd, hint.brands || [], !0)
                }
                // 1) 文件头（容器嗅探 / ftyp）和“moov 最可能所在的位置”并行读取，不再等文件头读完才去找 moov
                let headP = this.loader.readRange(0, Math.min(e, 4096) - 1, {
                        priority: 0
                    }),
                    TAIL = 1024 * 1024,
                    bs = 1048576,
                    lb = Math.floor((e - 1) / bs),
                    tf = lb * bs,
                    pre = null;
                e - tf < 524288 && lb > 0 && (tf -= bs);
                hint ? pre = this.loader.readRange(hint.off, Math.min(e, hint.off + hint.size) - 1, {
                    priority: 0
                }) : e > 3 * TAIL && (pre = this.loader.readRange(tf, e - 1, {
                    priority: 0
                }));
                pre && pre.catch(() => {});
                let a = await headP;
                this.sniff(a);
                let n = 0,
                    i = !1,
                    l = -1,
                    u = 0,
                    s = [];
                if (hint) l = hint.off, u = hint.size, i = !!hint.atEnd, s = hint.brands || [];
                else
                    for (let o = 0; o < Vv && n + 8 <= e; o++) {
                        let d = await this.loader.readRange(n, Math.min(e, n + 16) - 1, {
                                priority: 0
                            }),
                            h = new DataView(d.buffer, d.byteOffset, d.byteLength),
                            c = h.getUint32(0),
                            p = Qn(h, 4);
                        if (c === 1) {
                            if (d.byteLength < 16) break;
                            c = h.getUint32(8) * 4294967296 + h.getUint32(12)
                        } else c === 0 && (c = e - n);
                        if (c < 8) throw new k("bad-box", `\u4F4D\u4E8E ${n} \u7684\u76D2\u5B50\u957F\u5EA6\u65E0\u6548\uFF1A\u6587\u4EF6\u53EF\u80FD\u635F\u574F`);
                        if (p === "ftyp") {
                            let b = await this.loader.readRange(n + 8, Math.min(e, n + Math.min(c, 256)) - 1, {
                                    priority: 0
                                }),
                                g = new DataView(b.buffer, b.byteOffset, b.byteLength);
                            s = [Qn(g, 0)];
                            for (let E = 8; E + 4 <= b.byteLength; E += 4) s.push(Qn(g, E))
                        } else if (p === "mdat") i = !0;
                        else if (p === "moov") {
                            l = n, u = Math.min(c, e - n);
                            break
                        } else if (p === "moof") throw new k("fragmented-mp4", "\u5206\u7247 MP4\uFF08fMP4\uFF09\u6682\u4E0D\u652F\u6301\uFF1A\u8BF7\u4F7F\u7528\u666E\u901A MP4\uFF08\u53EF\u7528 ffmpeg -c copy -movflags +faststart \u91CD\u65B0\u5C01\u88C5\uFF09");
                        n += c
                    }
                if (l < 0) throw new k("no-moov", "\u6CA1\u6709\u627E\u5230 moov\uFF1A\u6587\u4EF6\u4E0D\u5B8C\u6574\uFF08\u4E0A\u4F20\u4E2D\u65AD\uFF09\u6216\u4E0D\u662F MP4 \u6587\u4EF6");
                if (u > cp) throw new k("moov-too-large", `moov \u76D2\u5B50 ${(u/1048576).toFixed(1)}MB \u8D85\u8FC7\u89E3\u6790\u4E0A\u9650 ${cp/1048576}MB`);
                let r = await this.loader.readRange(l, l + u - 1, {
                    priority: 0
                });
                try {
                    this.moov = op(r, e)
                } catch (er) {
                    if (hint && !this.noHint) {
                        try {
                            localStorage.removeItem("gpm:" + hk)
                        } catch {}
                        return this.noHint = !0, MOOV_CACHE.delete(hk), this.init()
                    }
                    throw er
                }
                if (this.moov.fragmented) throw new k("fragmented-mp4", "\u5206\u7247 MP4\uFF08fMP4\uFF09\u6682\u4E0D\u652F\u6301");
                return hk && (MOOV_CACHE.set(hk, r), MOOV_CACHE.size > 8 && MOOV_CACHE.delete(MOOV_CACHE.keys().next().value), saveHint(hk, {
                    off: l,
                    size: u,
                    atEnd: i,
                    brands: s
                })), this.finishInit(e, l, u, i, s, !1)
            }
            finishInit(e, l, u, i, s, c) {
                for (let o of this.moov.tracks) this.byId.set(o.info.id, o), this.warnings.push(...o.warnings);
                return this.info = {
                    duration: this.moov.duration || Math.max(0, ...this.moov.tracks.map(o => o.info.duration)),
                    brands: s,
                    fileSize: e,
                    moovOffset: l,
                    moovSize: u,
                    moovAtEnd: i,
                    tracks: this.moov.tracks.map(o => o.info),
                    fragmented: !1,
                    metaCached: !!c
                }, this.info
            }
            sniff(e) {
                if (e[0] === 26 && e[1] === 69 && e[2] === 223 && e[3] === 163) throw new k("container-unsupported", "\u6587\u4EF6\u662F Matroska / WebM \u5BB9\u5668\uFF08MKV\uFF09\u3002\u5F53\u524D\u7248\u672C\u7684\u89E3\u6790\u5668\u53EA\u652F\u6301 MP4 / MOV / M4A\uFF0C\u8BF7\u4E0B\u8F7D\u540E\u7528\u672C\u5730\u64AD\u653E\u5668\u6253\u5F00", !1);
                if (e[0] === 73 && e[1] === 68 && e[2] === 51) throw new k("container-unsupported", "\u6587\u4EF6\u662F MP3 / ID3 \u97F3\u9891\uFF0C\u8BF7\u4F7F\u7528\u539F\u751F\u97F3\u9891\u9884\u89C8", !1);
                if (e[0] === 82 && e[1] === 73 && e[2] === 70 && e[3] === 70) throw new k("container-unsupported", "\u6587\u4EF6\u662F RIFF \u5BB9\u5668\uFF08AVI / WAV\uFF09\uFF0C\u4E0D\u53D7 MP4 \u89E3\u6790\u5668\u652F\u6301", !1);
                let a = String.fromCharCode(e[4], e[5], e[6], e[7]);
                if (!["ftyp", "moov", "mdat", "free", "wide", "skip", "pnot", "junk", "styp", "uuid"].includes(a)) throw new k("not-mp4", `\u4E0D\u662F MP4 / MOV \u6587\u4EF6\uFF08\u9996\u4E2A\u76D2\u5B50 "${a.replace(/[^\x20-\x7e]/g,"?")}"\uFF09`, !1)
            }
            get tracks() {
                return this.moov.tracks
            }
            getTrack(e) {
                let a = this.byId.get(e);
                if (!a) throw new k("no-track", `\u8F68\u9053 ${e} \u4E0D\u5B58\u5728`);
                return a
            }
            firstTrack(e) {
                return this.moov.tracks.find(a => a.info.kind === e)
            }
            async readSamples(e, a, n, i = {}) {
                let l = this.getTrack(e),
                    u = l.index;
                n = Math.min(n, u.count);
                let s = [],
                    r = a;
                for (; r < n;) {
                    let o = r,
                        d = u.endOffset(r);
                    for (; o + 1 < n && u.off[o + 1] >= u.off[o] && u.off[o + 1] - d <= jv;) o++, d = Math.max(d, u.endOffset(o));
                    let h = u.off[r],
                        c = await this.loader.readRange(h, d - 1, {
                            priority: i.priority ?? 1,
                            generation: i.generation,
                            signal: i.signal
                        });
                    if (c.byteLength < d - h) throw new k("short-read", "\u8BFB\u53D6\u5230\u7684\u6837\u672C\u6570\u636E\u4E0D\u8DB3\uFF08\u6587\u4EF6\u88AB\u622A\u65AD\uFF1F\uFF09", !0);
                    for (let p = r; p <= o; p++) {
                        let b = u.off[p] - h;
                        s.push({
                            trackId: e,
                            timestamp: l.time.toSec(u.ptsTicks(p)),
                            dts: l.time.toSec(u.dts[p]),
                            duration: u.dur[p] / l.info.timescale,
                            isKeyFrame: u.isSync(p),
                            offset: u.off[p],
                            data: c.slice(b, b + u.size[p])
                        })
                    }
                    r = o + 1
                }
                return s
            }
            prefetchSamples(e, a, n, i, l) {
                let u = this.getTrack(e).index;
                if (n = Math.min(n, u.count), a >= n) return;
                let s = u.off[a],
                    r = u.endOffset(n - 1);
                r - s > 16 * 1024 * 1024 || this.loader.prefetch(s, r - 1, {
                    priority: i,
                    generation: l
                })
            }
        };
    var Po = 0;

    function $o(t = "pg") {
        Po = (Po + 1) % 16777215;
        let e = Math.floor(Math.random() * 1048575).toString(36);
        return `${t}${Date.now().toString(36)}${Po.toString(36)}${e}`.slice(0, 40)
    }
    var Zn = class {
        constructor(e = 300) {
            f(this, "max", e);
            f(this, "items", [])
        }
        push(e) {
            let a = {
                sessionId: "",
                seekGeneration: 0,
                fileId: "",
                range: "",
                status: 0,
                contentRange: "",
                contentLength: "",
                receivedBytes: 0,
                outputBytes: 0,
                ms: 0,
                cache: "",
                fallbackFull: !1,
                cancelled: !1,
                error: "",
                priority: 0,
                attempt: 0,
                at: Date.now(),
                ...e
            };
            this.items.push(a), this.items.length > this.max && this.items.shift()
        }
        recent(e = 50) {
            return this.items.slice(-e)
        }
        clear() {
            this.items = []
        }
        get size() {
            return this.items.length
        }
    };
    var fp = () => ({
            upstreamReceivedBytes: 0,
            usefulBytes: 0,
            discardedBytes: 0,
            downstreamBytes: 0,
            requests: 0,
            rangeRequests: 0,
            status206: 0,
            status200Fallback: 0,
            cacheHits: 0,
            coalesced: 0,
            cancelled: 0,
            retries: 0,
            http2Errors: 0,
            networkErrors: 0,
            failures: 0,
            inflight: 0,
            queued: 0,
            cacheBytes: 0,
            cacheLimit: 0
        }),
        Pi = class t {
            constructor(e) {
                f(this, "trace", new Zn);
                f(this, "t0", Ke());
                f(this, "openAt", Ke());
                f(this, "bufferingSince", null);
                f(this, "seekSince", new Map);
                f(this, "metrics");
                this.metrics = t.blank(e)
            }
            static blank(e) {
                return {
                    sessionId: e,
                    backend: "",
                    state: "idle",
                    codec: "",
                    initMs: null,
                    metadataMs: null,
                    firstFrameMs: null,
                    clickToPlayMs: null,
                    firstBufferingMs: null,
                    bufferingCount: 0,
                    bufferingTotalMs: 0,
                    seekCount: 0,
                    seekRecoveryMs: [],
                    decodeFailures: 0,
                    droppedFrames: 0,
                    backendSwitches: 0,
                    recoveries: 0,
                    playRejected: "",
                    events: []
                }
            }
            markOpen() {
                this.t0 = this.openAt = Ke(), this.mark("open")
            }
            mark(e) {
                let a = this.metrics.events;
                a.push({
                    t: Math.round(Ke() - this.t0),
                    name: e
                }), a.length > 200 && a.shift()
            }
            once(e) {
                this.metrics[e] === null && (this.metrics[e] = Math.round(Ke() - this.openAt), this.mark(e))
            }
            setState(e) {
                this.metrics.state = e, this.mark("state:" + e)
            }
            bufferingStart() {
                this.bufferingSince === null && (this.bufferingSince = Ke(), this.metrics.bufferingCount++, this.once("firstBufferingMs"))
            }
            bufferingEnd() {
                this.bufferingSince !== null && (this.metrics.bufferingTotalMs += Math.round(Ke() - this.bufferingSince), this.bufferingSince = null)
            }
            seekStart(e) {
                this.metrics.seekCount++, this.seekSince.set(e, Ke())
            }
            seekDone(e) {
                let a = this.seekSince.get(e);
                if (a !== void 0) {
                    this.seekSince.delete(e), this.metrics.seekRecoveryMs.push(Math.round(Ke() - a)), this.metrics.seekRecoveryMs.length > 50 && this.metrics.seekRecoveryMs.shift();
                    for (let n of [...this.seekSince.keys()]) n < e && this.seekSince.delete(n)
                }
            }
        };

    function Ke() {
        return typeof performance < "u" ? performance.now() : Date.now()
    }
    var B = class extends Error {
            constructor(a, n, i = {}) {
                super(n);
                f(this, "kind");
                f(this, "retriable");
                f(this, "status");
                f(this, "retryAfterMs");
                f(this, "code");
                this.kind = a, this.code = a, this.name = a === "aborted" || a === "preempted" || a === "destroyed" ? "AbortError" : "LoaderError", this.retriable = !!i.retriable, this.status = i.status || 0, this.retryAfterMs = i.retryAfterMs || 0
            }
        },
        Qv = /^bytes (\d+)-(\d+)\/(\d+|\*)$/,
        Xv = 32 * 1024 * 1024,
        Hu = class {
            constructor(e, a = {}) {
                f(this, "url", e);
                f(this, "label");
                f(this, "fetchImpl");
                f(this, "timeoutMs");
                this.fetchImpl = a.fetchImpl || ((...n) => fetch(...n)), this.timeoutMs = a.timeoutMs ?? 3e4, this.label = e.replace(/[?#].*$/, "")
            }
            async fetchRange(e, a, n) {
                let i = new AbortController,
                    l = !1,
                    u = () => i.abort();
                if (n.signal.aborted) throw new B("aborted", "\u8BF7\u6C42\u5DF2\u53D6\u6D88");
                n.signal.addEventListener("abort", u, {
                    once: !0
                });
                let s = setTimeout(() => {
                    l = !0, i.abort()
                }, this.timeoutMs);
                try {
                    let r;
                    try {
                        r = await this.fetchImpl(this.url, {
                            headers: {
                                Range: `bytes=${e}-${a}`,
                                "X-Gp-Req": n.requestId,
                                "X-Gp-Session": n.sessionId,
                                "X-Gp-Seek": String(n.generation)
                            },
                            signal: i.signal,
                            credentials: "same-origin"
                        })
                    } catch (b) {
                        throw this.classify(b, n.signal, l)
                    }
                    let o = r.headers.get("X-Gp-Cache") || "",
                        d = r.headers.get("Content-Length") || "",
                        h = r.headers.get("Content-Range") || "";
                    if (r.status === 416) throw this.drop(r), new B("range-not-satisfiable", "Range \u8D85\u51FA\u6587\u4EF6\u8303\u56F4 (416)", {
                        status: 416
                    });
                    if (r.status === 206) {
                        let b = Qv.exec(h.trim());
                        if (!b) throw this.drop(r), new B("range-mismatch", "206 \u54CD\u5E94\u7F3A\u5C11\u5408\u6CD5\u7684 Content-Range", {
                            status: 206,
                            retriable: !0
                        });
                        let g = +b[1],
                            E = +b[2],
                            y = b[3] === "*" ? -1 : +b[3];
                        if (g !== e || E < g || E > a || y < 0 || E >= y) throw this.drop(r), new B("range-mismatch", `Content-Range ${h} \u4E0E\u8BF7\u6C42 bytes=${e}-${a} \u4E0D\u7B26`, {
                            status: 206,
                            retriable: !0
                        });
                        let m;
                        try {
                            m = await r.arrayBuffer()
                        } catch (S) {
                            throw this.classify(S, n.signal, l)
                        }
                        let v = E - g + 1;
                        if (m.byteLength !== v || d && +d !== v) throw new B("length-mismatch", `\u671F\u671B ${v} \u5B57\u8282\uFF0C\u5B9E\u9645 ${m.byteLength}\uFF08Content-Length ${d||"\u65E0"}\uFF09`, {
                            status: 206,
                            retriable: !0
                        });
                        return {
                            data: new Uint8Array(m),
                            start: g,
                            total: y,
                            status: 206,
                            contentRange: h,
                            contentLength: d,
                            received: m.byteLength,
                            discarded: 0,
                            fallbackFull: !1,
                            serverCache: o,
                            up: r.headers.get("X-Gp-Up") || ""
                        }
                    }
                    if (r.status === 200) return await this.readFullFallback(r, e, a, d, n, l, o);
                    this.drop(r);
                    let c = parseInt(r.headers.get("Retry-After") || "0", 10),
                        p = r.status >= 500 || r.status === 404 || r.status === 408 || r.status === 429;
                    throw new B("http", `HTTP ${r.status}`, {
                        status: r.status,
                        retriable: p,
                        retryAfterMs: c > 0 ? Math.min(c, 10) * 1e3 : 0
                    })
                } finally {
                    clearTimeout(s), n.signal.removeEventListener("abort", u)
                }
            }
            async readFullFallback(e, a, n, i, l, u, s) {
                if (a > Xv || !e.body) throw this.drop(e), new B("range-ignored", "\u670D\u52A1\u5668\u5FFD\u7565\u4E86 Range\uFF0C\u4E14\u76EE\u6807\u4F4D\u7F6E\u8FC7\u8FDC\uFF0C\u653E\u5F03\u6574\u6587\u4EF6\u56DE\u9000", {
                    status: 200
                });
                let r = n - a + 1,
                    o = new Uint8Array(r),
                    d = 0,
                    h = 0,
                    c = 0,
                    p = e.body.getReader();
                try {
                    for (; h < r;) {
                        let {
                            done: g,
                            value: E
                        } = await p.read();
                        if (g) break;
                        c += E.byteLength;
                        let y = E;
                        if (d < a) {
                            let m = Math.min(a - d, y.byteLength);
                            d += m, y = y.subarray(m)
                        }
                        if (y.byteLength) {
                            let m = Math.min(r - h, y.byteLength);
                            o.set(y.subarray(0, m), h), h += m
                        }
                    }
                } catch (g) {
                    throw this.classify(g, l.signal, u)
                } finally {
                    try {
                        await p.cancel()
                    } catch {}
                }
                let b = i ? +i : a + h;
                return {
                    data: o.subarray(0, h),
                    start: a,
                    total: b,
                    status: 200,
                    contentRange: "",
                    contentLength: i,
                    received: c,
                    discarded: Math.min(c, a),
                    fallbackFull: !0,
                    serverCache: s
                }
            }
            drop(e) {
                try {
                    e.body?.cancel().catch(() => {})
                } catch {}
            }
            classify(e, a, n) {
                if (e instanceof B) return e;
                if (n) return new B("timeout", "\u8BF7\u6C42\u8D85\u65F6", {
                    retriable: !0
                });
                if (a.aborted) return new B("aborted", "\u8BF7\u6C42\u5DF2\u53D6\u6D88");
                let i = String(e?.message || e);
                return /http2|http\/2|protocol/i.test(i) ? new B("http2", "HTTP/2 \u534F\u8BAE\u9519\u8BEF\uFF1A" + i, {
                    retriable: !0
                }) : e?.name === "AbortError" ? new B("network", "\u8FDE\u63A5\u88AB\u4E2D\u65AD", {
                    retriable: !0
                }) : new B("network", "\u7F51\u7EDC\u9519\u8BEF\uFF1A" + i, {
                    retriable: !0
                })
            }
        },
        qu = class {
            constructor(e, a = 0) {
                f(this, "blob", e);
                f(this, "latencyMs", a);
                f(this, "label", "blob")
            }
            async fetchRange(e, a, n) {
                if (n.signal.aborted) throw new B("aborted", "\u8BF7\u6C42\u5DF2\u53D6\u6D88");
                this.latencyMs && await new Promise((s, r) => {
                    let o = setTimeout(s, this.latencyMs);
                    n.signal.addEventListener("abort", () => {
                        clearTimeout(o), r(new B("aborted", "\u8BF7\u6C42\u5DF2\u53D6\u6D88"))
                    }, {
                        once: !0
                    })
                });
                let i = this.blob.size;
                if (e >= i) throw new B("range-not-satisfiable", "Range \u8D85\u51FA\u6587\u4EF6\u8303\u56F4", {
                    status: 416
                });
                let l = Math.min(a, i - 1),
                    u = new Uint8Array(await this.blob.slice(e, l + 1).arrayBuffer());
                return {
                    data: u,
                    start: e,
                    total: i,
                    status: 206,
                    contentRange: `bytes ${e}-${l}/${i}`,
                    contentLength: String(u.length),
                    received: u.length,
                    discarded: 0,
                    fallbackFull: !1,
                    serverCache: ""
                }
            }
        };
    var Wo = class {
            constructor() {
                f(this, "flights", []);
                f(this, "refs", 0);
                f(this, "aborted", !1);
                f(this, "priority", 99);
                f(this, "abortImpl", null);
                f(this, "setPriorityImpl", null)
            }
        },
        Lu = class {
            constructor() {
                f(this, "map", new Map);
                f(this, "joined", 0)
            }
            get size() {
                return this.map.size
            }
            find(e) {
                return this.map.get(e)
            }
            createGroup(e) {
                let a = new Wo;
                for (let n of e) {
                    let i, l, u = new Promise((r, o) => {
                        i = r, l = o
                    });
                    u.catch(() => {});
                    let s = {
                        key: n,
                        promise: u,
                        resolve: i,
                        reject: l,
                        refs: 0,
                        settled: !1,
                        group: a
                    };
                    a.flights.push(s), this.map.set(n, s)
                }
                return a
            }
            join(e, a = !1) {
                e.refs++, e.group.refs++, a && this.joined++
            }
            leave(e) {
                e.refs <= 0 || (e.refs--, e.group.refs--, e.group.refs <= 0 && !e.group.aborted && e.group.flights.some(a => !a.settled) && this.abortGroup(e.group))
            }
            settle(e, a) {
                e.settled || (e.settled = !0, this.map.get(e.key) === e && this.map.delete(e.key), e.resolve(a))
            }
            fail(e, a) {
                e.settled || (e.settled = !0, this.map.get(e.key) === e && this.map.delete(e.key), e.reject(a))
            }
            abortGroup(e, a) {
                if (!e.aborted) {
                    e.aborted = !0;
                    for (let n of e.flights) this.map.get(n.key) === n && this.map.delete(n.key);
                    if (e.abortImpl?.(), a)
                        for (let n of e.flights) this.fail(n, a)
                }
            }
            clear() {
                for (let e of [...this.map.values()]) this.abortGroup(e.group);
                this.map.clear()
            }
        };
    var Zv = "v4",
        Gu = class {
            constructor(e) {
                f(this, "limit", e);
                f(this, "map", new Map);
                f(this, "bytes", 0)
            }
            get(e) {
                let a = this.map.get(e);
                return a && (this.map.delete(e), this.map.set(e, a)), a
            }
            set(e, a) {
                let n = this.map.get(e);
                n && (this.bytes -= n.byteLength, this.map.delete(e)), this.map.set(e, a), this.bytes += a.byteLength, this.trimTo(this.limit)
            }
            trimTo(e) {
                for (let a of this.map.keys()) {
                    if (this.bytes <= e) break;
                    let n = this.map.get(a);
                    this.map.delete(a), this.bytes -= n.byteLength
                }
            }
            trim(e) {
                this.trimTo(Math.floor(this.limit * e))
            }
            evictBlocks(prefix, below) {
                let freed = 0;
                for (let a of [...this.map.keys()]) {
                    if (!a.startsWith(prefix)) continue;
                    let n = +a.slice(prefix.length);
                    n > 0 && n < below && (freed += this.map.get(a).byteLength, this.bytes -= this.map.get(a).byteLength, this.map.delete(a))
                }
                return freed
            }
            dropPrefix(e) {
                for (let a of [...this.map.keys()]) a.startsWith(e) && (this.bytes -= this.map.get(a).byteLength, this.map.delete(a))
            }
            clear() {
                this.map.clear(), this.bytes = 0
            }
            get count() {
                return this.map.size
            }
        };

    function gpLS(k) {
        try { return localStorage.getItem(k) } catch { return null }
    }

    function gpThreads() {
        let v = parseInt(gpLS("gp_pthreads") || "", 10);
        if (v >= 1) return Math.min(16, v);
        return typeof navigator < "u" && /Mobi|Android/i.test(navigator.userAgent || "") ? 8 : 16
    }

    function dp() {
        let t = typeof navigator < "u" && navigator.deviceMemory || 4,
            m = typeof navigator < "u" && /Mobi|Android/i.test(navigator.userAgent || "");
        return Math.min(512, Math.max(256, t * 64)) * 1024 * 1024
    }
    var Kv = (t, e) => new Promise((a, n) => {
            if (e.aborted) return n(new B("aborted", "\u5DF2\u53D6\u6D88"));
            let i = setTimeout(() => {
                    e.removeEventListener("abort", l), a()
                }, t),
                l = () => {
                    clearTimeout(i), n(new B("aborted", "\u5DF2\u53D6\u6D88"))
                };
            e.addEventListener("abort", l, {
                once: !0
            })
        }),
        Yu = class {
            constructor(e) {
                f(this, "o", e);
                f(this, "stats", fp());
                f(this, "total", -1);
                f(this, "blockSize");
                f(this, "maxRun");
                f(this, "maxRetries");
                f(this, "retryBase");
                f(this, "table", new Lu);
                f(this, "consumers", new Set);
                f(this, "destroyed", !1);
                f(this, "currentGen", 0);
                this.blockSize = e.blockSize || 1024 * 1024, this.maxRun = e.maxRunBlocks || 4, this.maxRetries = e.maxRetries ?? 12, this.retryBase = e.retryBaseMs ?? 400, this.okStreak = 0, this.meter = new Sm, this.baseConc = e.scheduler ? e.scheduler.concurrency : 4
            }
            key(e) {
                return `${Zv}|${this.o.fileKey}|${this.total}|${e}`
            }
            assumeSize(e) {
                // 宿主已经从文件索引里知道文件大小：不用先下载一个块来“探测”，文件头和 moov 可以立刻并行读取；第一个真实响应会校验大小
                return this.total = e, this.verifySize = e, {
                    total: e
                }
            }
            async probe(e) {
                let a = new AbortController,
                    n = () => a.abort();
                e.addEventListener("abort", n, {
                    once: !0
                });
                try {
                    let i = await this.fetchWithRetry(0, this.blockSize - 1, a.signal, 0, 0);
                    this.total = i.total;
                    let l = Math.min(this.blockSize, i.total);
                    return i.data.byteLength >= l && this.o.store.set(this.key(0), i.data.slice(0, l)), i
                } finally {
                    e.removeEventListener("abort", n)
                }
            }
            cancelObsolete(e) {
                this.currentGen = Math.max(this.currentGen, e);
                for (let a of [...this.consumers]) a.generation !== void 0 && a.generation < e && a.cancel(new B("aborted", "\u5DF2\u88AB\u66F4\u65B0\u7684 Seek \u53D6\u4EE3"))
            }
            read(e, a, n = {}) {
                if (this.destroyed) return Promise.reject(new B("destroyed", "\u52A0\u8F7D\u5668\u5DF2\u9500\u6BC1"));
                if (this.total < 0) return Promise.reject(new B("network", "\u6587\u4EF6\u5C1A\u672A\u6253\u5F00"));
                let i = Math.min(a, this.total - 1);
                if (e < 0 || e > i) return Promise.resolve(new Uint8Array(0));
                let l = n.priority ?? 1,
                    u = this.blockSize,
                    s = Math.floor(e / u),
                    r = Math.floor(i / u);
                return new Promise((o, d) => {
                    let h = {
                            generation: n.generation,
                            flights: [],
                            done: !1,
                            cancel: g => {
                                if (!h.done) {
                                    h.done = !0, this.consumers.delete(h), this.stats.cancelled++;
                                    for (let E of h.flights) this.table.leave(E);
                                    n.signal?.removeEventListener("abort", c), d(g)
                                }
                            }
                        },
                        c = () => h.cancel(new B("aborted", "\u8BF7\u6C42\u5DF2\u53D6\u6D88"));
                    if (n.signal) {
                        if (n.signal.aborted) return d(new B("aborted", "\u8BF7\u6C42\u5DF2\u53D6\u6D88"));
                        n.signal.addEventListener("abort", c, {
                            once: !0
                        })
                    }
                    this.consumers.add(h);
                    let p = new Array(r - s + 1),
                        b = [];
                    for (let g = s; g <= r; g++) {
                        let E = this.o.store.get(this.key(g));
                        if (E) {
                            this.stats.cacheHits++, this.meter.addCache(E.byteLength || this.blockSize), p[g - s] = E;
                            continue
                        }
                        let y = this.table.find(this.key(g));
                        if (y) {
                            this.table.join(y, !0), this.stats.coalesced++, h.flights.push(y), p[g - s] = y, y.group.setPriorityImpl?.(l);
                            continue
                        }
                        b.push(g)
                    }
                    for (let g = 0; g < b.length;) {
                        let E = g;
                        for (; E + 1 < b.length && b[E + 1] === b[E] + 1 && E + 1 - g < this.maxRun;) E++;
                        let y = b.slice(g, E + 1),
                            m = this.table.createGroup(y.map(v => this.key(v)));
                        m.flights.forEach((v, S) => {
                            this.table.join(v), h.flights.push(v), p[y[S] - s] = v
                        }), this.launch(m, y, l, n.generation ?? 0), g = E + 1
                    }
                    if (!n.background && l < 4) {
                        let gpEnd = Math.min(this.total, i + 1 + Math.min(this.o.store.limit / 4, 64 * 1024 * 1024));
                        queueMicrotask(() => {
                            for (let x = i + 1; x < gpEnd && !this.destroyed; x += 4 * u) this.read(x, Math.min(x + 4 * u, gpEnd) - 1, {
                                priority: 5,
                                generation: n.generation,
                                background: !0
                            }).catch(() => {})
                        })
                    }
                    Promise.all(p.map(g => g instanceof Uint8Array ? g : g.promise)).then(g => {
                        if (h.done) return;
                        h.done = !0, this.consumers.delete(h), n.signal?.removeEventListener("abort", c);
                        for (let m of h.flights) this.table.leave(m);
                        let E = new Uint8Array(i - e + 1),
                            y = 0;
                        for (let m = 0; m < g.length; m++) {
                            let v = (s + m) * u,
                                S = Math.max(e, v) - v,
                                A = Math.min(i + 1, v + g[m].byteLength) - v,
                                x = g[m].subarray(S, A);
                            E.set(x, y), y += x.byteLength
                        }
                        n.background || (this.stats.usefulBytes += E.byteLength), o(E)
                    }, g => {
                        if (!h.done) {
                            h.done = !0, this.consumers.delete(h), n.signal?.removeEventListener("abort", c);
                            for (let E of h.flights) this.table.leave(E);
                            d(g)
                        }
                    })
                })
            }
            launch(e, a, n, i) {
                e.priority = n;
                let l = this.o.scheduler.schedule(u => this.runGroup(e, a, u, i), n);
                e.abortImpl = () => l.cancel("aborted"), e.setPriorityImpl = u => {
                    u < e.priority && (e.priority = u, l.setPriority(u))
                }, l.promise.catch(u => {
                    for (let s of e.flights) this.table.fail(s, u)
                })
            }
            async runGroup(e, a, n, i) {
                let l = this.blockSize,
                    u = a[0],
                    s = a[a.length - 1];
                for (; u <= s;) {
                    if (e.aborted && n.aborted) throw new B("aborted", "\u5DF2\u53D6\u6D88");
                    let r = u * l,
                        o = Math.min((s + 1) * l, this.total) - 1,
                        d = await this.fetchWithRetry(r, o, n, e.priority, i),
                        h = 0,
                        c = u;
                    for (; h < d.data.byteLength && c <= s;) {
                        let p = Math.min((c + 1) * l, this.total) - c * l;
                        if (d.data.byteLength - h < p) break;
                        let b = d.data.slice(h, h + p);
                        this.o.store.set(this.key(c), b), this.table.settle(e.flights[c - a[0]], b), h += p, c++
                    }
                    if (c === u) throw new B("empty-response", "\u670D\u52A1\u5668\u8FD4\u56DE\u7684\u6570\u636E\u4E0D\u8DB3\u4E00\u4E2A\u5B8C\u6574\u5757", {
                        retriable: !1
                    });
                    u = c
                }
            }
            async fetchWithRetry(e, a, n, i, l) {
                let u = 0;
                for (;;) {
                    let s = $o("pg"),
                        r = Date.now();
                    this.stats.requests++, this.stats.rangeRequests++;
                    try {
                        let o = await this.o.source.fetchRange(e, a, {
                            signal: n,
                            requestId: s,
                            sessionId: this.o.sessionId,
                            generation: l
                        });
                        if (this.verifySize && o.total > 0) {
                            if (o.total !== this.verifySize) throw this.verifySize = 0, new B("size-changed", "\u6587\u4EF6\u5927\u5C0F\u4E0E\u7D22\u5F15\u4E0D\u4E00\u81F4\uFF08\u6587\u4EF6\u53EF\u80FD\u5DF2\u88AB\u66FF\u6362\uFF09\uFF0C\u8BF7\u5237\u65B0\u9875\u9762\u540E\u91CD\u8BD5", {
                                retriable: !1
                            });
                            this.verifySize = 0
                        }
                        return this.noteOk(), this.meter.addNet(o.data.byteLength, r, Date.now()), o.up && (() => { let q = String(o.up).split(";"), bb = +q[0], mm = +q[1]; bb > 0 && mm >= 0 && this.meter.addUp(bb, mm) })(), o.status === 206 && this.stats.status206++, o.fallbackFull && this.stats.status200Fallback++, this.stats.upstreamReceivedBytes += o.received, this.stats.downstreamBytes += o.received, this.stats.discardedBytes += o.discarded, o.serverCache === "hit" && this.stats.cacheHits++, this.o.trace.push({
                            requestId: s,
                            sessionId: this.o.sessionId,
                            seekGeneration: l,
                            fileId: this.o.fileKey,
                            range: `${e}-${a}`,
                            status: o.status,
                            contentRange: o.contentRange,
                            contentLength: o.contentLength,
                            receivedBytes: o.received,
                            outputBytes: o.data.byteLength,
                            ms: Date.now() - r,
                            cache: o.serverCache || "",
                            fallbackFull: o.fallbackFull,
                            priority: i,
                            attempt: u
                        }), o
                    } catch (o) {
                        let d = o instanceof B ? o : new B("network", String(o?.message || o), {
                                retriable: !0
                            }),
                            h = d.kind === "aborted" || d.kind === "preempted" || d.kind === "destroyed";
                        if (d.kind === "http2" ? this.stats.http2Errors++ : (d.kind === "network" || d.kind === "timeout") && this.stats.networkErrors++, this.o.trace.push({
                                requestId: s,
                                sessionId: this.o.sessionId,
                                seekGeneration: l,
                                fileId: this.o.fileKey,
                                range: `${e}-${a}`,
                                status: d.status,
                                ms: Date.now() - r,
                                cancelled: h,
                                error: d.kind,
                                priority: i,
                                attempt: u
                            }), h || n.aborted) throw h ? d : new B("aborted", "\u5DF2\u53D6\u6D88");
                        if (!d.retriable || u >= this.maxRetries) throw this.stats.failures++, d;
                        u++, this.stats.retries++, d.kind === "http" && (d.status >= 500 || d.status === 429) && this.noteCongestion();
                        let c = d.retryAfterMs || Math.min(1e4, this.retryBase * 2 ** (u - 1)) * (.7 + Math.random() * .6);
                        await Kv(c, n)
                    }
                }
            }
            noteOk() {
                let e = this.o.scheduler;
                ++this.okStreak >= 8 && e.concurrency < this.baseConc && (e.setConcurrency(e.concurrency + 1), this.okStreak = 0)
            }
            noteCongestion() {
                let e = this.o.scheduler;
                this.okStreak = 0, Date.now() - (this.lastCut || 0) > 1500 && e.concurrency > 2 && (this.lastCut = Date.now(), e.setConcurrency(Math.max(2, Math.ceil(e.concurrency / 2))))
            }
            snapshot() {
                let e = this.o.scheduler.stats;
                return {
                    ...this.stats,
                    inflight: e.running,
                    queued: e.queued,
                    cacheBytes: this.o.store.bytes,
                    cacheLimit: this.o.store.limit,
                    speed: this.meter.snapshot()
                }
            }
            destroy() {
                if (this.destroyed) return;
                this.destroyed = !0;
                let e = new B("destroyed", "\u52A0\u8F7D\u5668\u5DF2\u9500\u6BC1");
                for (let a of [...this.consumers]) a.cancel(e);
                this.table.clear(), this.o.store.trim(.25)
            }
        };
var Sm = class {
        constructor() {
            this.net = [], this.cache = [], this.up = [], this.total = 0, this.totalUp = 0, this.first = 0, this.peak = 0
        }
        addNet(b, t0, t1) {
            if (!(b > 0)) return;
            t1 = t1 || Date.now(), t0 = Math.min(t0 || t1, t1 - 1), this.first || (this.first = t0), this.total += b, this.net.push([t0, t1, b]), this.trim();
            let r = this.rate(this.net, 2e3, t1);
            r > this.peak && (this.peak = r)
        }
        addCache(b) {
            if (b > 0) {
                let t = Date.now();
                this.cache.push([t - 1, t, b]), this.trim()
            }
        }
        addUp(b, ms) {
            if (b > 0) {
                let t = Date.now();
                this.totalUp += b, this.up.push([t - Math.max(1, ms), t, b])
            }
        }
        trim() {
            let c = Date.now() - 6e4;
            for (let a of [this.net, this.cache, this.up])
                for (; a.length && a[0][1] < c;) a.shift()
        }
        rate(arr, win, now) {
            now = now || Date.now(), win = Math.min(win, Math.max(500, now - (this.first || now)));
            let s = now - win,
                sum = 0;
            for (let [a, b, n] of arr) {
                if (b <= s || a >= now) continue;
                sum += n * (Math.min(b, now) - Math.max(a, s)) / (b - a)
            }
            return sum / (win / 1e3)
        }
        snapshot() {
            if (!this.first) return null;
            let now = Date.now(),
                rt = this.rate(this.net, 3e3, now),
                avg = this.rate(this.net, 3e4, now);
            return {
                rtMBps: rt / 1048576,
                rtMbps: rt * 8 / 1e6,
                avgMbps: avg * 8 / 1e6,
                avgMBps: avg / 1048576,
                peakMbps: this.peak * 8 / 1e6,
                peakMBps: this.peak / 1048576,
                cacheMBps: this.rate(this.cache, 3e3, now) / 1048576,
                upMBps: this.up.length ? this.rate(this.up, 3e3, now) / 1048576 : null,
                totalMB: this.total / 1048576,
                upMB: this.totalUp / 1048576
            }
        }
    };
        var Vu = class {
        constructor(e = 6) {
            f(this, "concurrency", e);
            f(this, "queue", []);
            f(this, "running", new Set);
            f(this, "seq", 0);
            f(this, "preempted", 0)
        }
        setConcurrency(e) {
            this.concurrency = Math.max(1, e), this.pump()
        }
        get stats() {
            return {
                running: this.running.size,
                queued: this.queue.length,
                concurrency: this.concurrency,
                preempted: this.preempted
            }
        }
        schedule(e, a) {
            let n, i, l = new Promise((s, r) => {
                n = s, i = r
            });
            l.catch(() => {});
            let u = {
                run: e,
                priority: a,
                seq: ++this.seq,
                state: "queued",
                ctrl: null,
                resolve: n,
                reject: i,
                abortKind: "aborted"
            };
            return this.queue.push(u), a <= 2 && this.preemptFor(), this.pump(), {
                promise: l,
                get priority() {
                    return u.priority
                },
                get state() {
                    return u.state
                },
                setPriority: s => {
                    s < u.priority && u.state !== "done" && (u.priority = s, u.state === "queued" && (s <= 2 && this.preemptFor(), this.pump()))
                },
                cancel: (s = "aborted") => this.cancel(u, s)
            }
        }
        cancel(e, a) {
            if (e.state !== "done") {
                if (e.state === "queued") {
                    this.queue = this.queue.filter(n => n !== e), e.state = "done", e.reject(new B(a, a === "preempted" ? "\u88AB\u66F4\u9AD8\u4F18\u5148\u7EA7\u8BF7\u6C42\u62A2\u5360" : "\u8BF7\u6C42\u5DF2\u53D6\u6D88"));
                    return
                }
                e.abortKind = a, e.ctrl?.abort()
            }
        }
        preemptFor() {
            if (this.running.size < this.concurrency) return;
            let e = null;
            for (let a of this.running) a.priority >= 4 && (!e || a.priority > e.priority || a.priority === e.priority && a.seq > e.seq) && (e = a);
            e && (this.preempted++, this.cancel(e, "preempted"))
        }
        allowed(e) {
            let a = 0,
                n = 0;
            for (let i of this.running) i.priority >= 4 && a++, i.priority >= 6 && n++;
            return !(e.priority >= 6 && n >= Math.max(1, Math.floor(this.concurrency / 3)) || e.priority >= 4 && a >= Math.max(1, this.concurrency - 1))
        }
        pump() {
            for (; this.running.size < this.concurrency && this.queue.length;) {
                let e = null;
                for (let a of this.queue) this.allowed(a) && (!e || a.priority < e.priority || a.priority === e.priority && a.seq < e.seq) && (e = a);
                if (!e) return;
                this.queue = this.queue.filter(a => a !== e), this.start(e)
            }
        }
        start(e) {
            e.state = "running", e.ctrl = new AbortController, this.running.add(e);
            let a;
            try {
                a = e.run(e.ctrl.signal)
            } catch (n) {
                a = Promise.reject(n)
            }
            a.then(n => {
                e.state = "done", e.resolve(n)
            }, n => {
                e.state = "done", e.ctrl?.signal.aborted && !(n instanceof B && !n.retriable && n.kind !== "aborted") ? e.reject(new B(e.abortKind, e.abortKind === "preempted" ? "\u88AB\u66F4\u9AD8\u4F18\u5148\u7EA7\u8BF7\u6C42\u62A2\u5360" : "\u8BF7\u6C42\u5DF2\u53D6\u6D88")) : e.reject(n)
            }).finally(() => {
                this.running.delete(e), this.pump()
            })
        }
    };
    var hp = null;

    function Jv() {
        return hp || (hp = new Gu(dp()))
    }
    var ju = class {
        constructor(e) {
            f(this, "opts", e);
            f(this, "rm", null);
            f(this, "info", null);
            f(this, "ctrl", new AbortController);
            f(this, "trace");
            f(this, "scheduler");
            f(this, "ownScheduler");
            this.trace = e.trace || new Zn, this.ownScheduler = !e.scheduler, this.scheduler = e.scheduler || new Vu(e.concurrency ?? gpThreads())
        }
        async open(e) {
            let a = this.opts.source,
                n;
            if (a) n = e.fileId || e.name || a.label;
            else if (e.blob) a = new qu(e.blob), n = `blob:${e.name||""}:${e.blob.size}:${e.blob.lastModified||0}`;
            else if (e.url) a = new Hu(e.url, {
                fetchImpl: this.opts.fetchImpl
            }), n = e.fileId || e.url.replace(/[?#].*$/, "") + (e.fileId ? "" : e.url.match(/[?&]id=([^&]+)/)?.[1] || "");
            else throw new B("network", "\u7F3A\u5C11\u5A92\u4F53\u5730\u5740");
            let i = new Yu({
                source: a,
                sessionId: this.opts.sessionId,
                scheduler: this.scheduler,
                store: this.opts.store || Jv(),
                trace: this.trace,
                blockSize: this.opts.blockSize,
                retryBaseMs: this.opts.retryBaseMs,
                maxRetries: this.opts.maxRetries,
                fileKey: n
            });
            this.rm = i;
            let l = e.url && e.size > 0 && !this.opts.source ? i.assumeSize(e.size) : await i.probe(this.ctrl.signal);
            return this.info = {
                size: l.total,
                name: e.name || "",
                mime: e.mime || "",
                fileKey: n
            }, this.info
        }
        readRange(e, a, n = {}) {
            return this.rm ? this.rm.read(e, a, {
                signal: this.ctrl.signal.aborted ? this.ctrl.signal : n.signal,
                ...n
            }) : Promise.reject(new B("network", "\u52A0\u8F7D\u5668\u5C1A\u672A\u6253\u5F00"))
        }
        prefetch(e, a, n = {}) {
            this.readRange(e, a, {
                priority: 4,
                ...n,
                background: !0
            }).catch(() => {})
        }
        cancelObsolete(e) {
            this.rm?.cancelObsolete(e)
        }
        getFileInfo() {
            if (!this.info) throw new B("network", "\u6587\u4EF6\u5C1A\u672A\u6253\u5F00");
            return this.info
        }
        getStats() {
            return this.rm ? this.rm.snapshot() : {}
        }
        async destroy() {
            this.ctrl.abort(), this.rm?.destroy(), this.rm = null, this.ownScheduler
        }
    };
    var $i = class {
        constructor(e, a = 120) {
            f(this, "host", e);
            f(this, "minIntervalMs", a);
            f(this, "latest", null);
            f(this, "running", !1);
            f(this, "waiters", []);
            f(this, "timer", null);
            f(this, "lastCommit", 0);
            f(this, "destroyed", !1);
            f(this, "target", null)
        }
        request(e) {
            if (this.destroyed) return Promise.resolve();
            this.latest = e, this.target = e;
            let a = new Promise(n => this.waiters.push(n));
            return this.running ? this.host.cancelObsolete(this.host.session.bumpSeek()) : this.schedule(), a
        }
        schedule() {
            if (this.timer) return;
            let e = Math.max(0, this.minIntervalMs - (Date.now() - this.lastCommit));
            this.timer = setTimeout(() => {
                this.timer = null, this.run()
            }, e)
        }
        async run() {
            if (!(this.running || this.destroyed)) {
                this.running = !0;
                try {
                    for (; this.latest !== null && !this.destroyed;) {
                        let e = this.latest;
                        this.latest = null, this.lastCommit = Date.now();
                        let a = this.host.session.bumpSeek();
                        this.host.cancelObsolete(a), this.host.onSeekStart(e, a);
                        try {
                            await this.host.doSeek(e, a), this.latest === null && this.host.session.isCurrentSeek(a) && this.host.onSeekDone(e, a)
                        } catch (n) {
                            this.latest === null && this.host.session.isCurrentSeek(a) && this.host.onSeekFailed(n, e, a)
                        }
                    }
                } finally {
                    this.running = !1, this.target = null, this.waiters.splice(0).forEach(a => a())
                }
            }
        }
        get busy() {
            return this.running || this.latest !== null
        }
        destroy() {
            this.destroyed = !0, this.latest = null, this.timer && (clearTimeout(this.timer), this.timer = null), this.waiters.splice(0).forEach(e => e())
        }
    };
    var Ma = class {
        static locate(e, a) {
            let n = e.index,
                i = Math.max(0, a),
                l = n.keyframeBefore(i, e.time);
            return {
                index: l,
                time: e.time.toSec(n.ptsTicks(l)),
                offset: n.off[l]
            }
        }
        static locateAt(e, a) {
            let n = e.index,
                i = n.indexAtTime(Math.max(0, a), e.time);
            return {
                index: i,
                time: e.time.toSec(n.ptsTicks(i)),
                offset: n.off[i]
            }
        }
        static byteRange(e, a, n) {
            let i = e.index,
                l = i.spanEnd(a.index, n, 64 * 1024 * 1024, e.time);
            return [a.offset, i.endOffset(Math.max(a.index, l - 1)) - 1]
        }
    };
    var Qu = class {
        constructor(e) {
            f(this, "aheadSec");
            f(this, "behindSec", 15);
            f(this, "maxAhead");
            let a = e.memoryGB || 4,
                n = Math.min(48, Math.max(12, a * 6)) * 1024 * 1024,
                i = Math.max(e.bitrate, 2e5);
            this.maxAhead = Math.min(60, Math.max(10, n * 8 / i)), this.aheadSec = this.maxAhead
        }
        onQuotaExceeded() {
            this.aheadSec = Math.max(4, this.aheadSec * .5), this.behindSec = Math.max(3, this.behindSec * .5)
        }
        relax() {
            this.aheadSec = Math.min(this.maxAhead, this.aheadSec + 1)
        }
        async evictBehind(e, a, n = 0) {
            let i = 0,
                l = a - this.behindSec;
            if (l <= 1) return 0;
            for (let u of e) {
                let s = u.ranges();
                if (!s.length || s[0].start >= l - 1) continue;
                let r = Math.min(l, s[0].end);
                if (!(r - s[0].start < 1)) try {
                    await u.remove(s[0].start, r, n), i += r - s[0].start
                } catch {}
            }
            return i
        }
        async evictFar(e, a, n, i = 0) {
            let l = a + this.aheadSec * 2 + 10;
            if (!(l >= n))
                for (let u of e) {
                    let s = u.ranges(),
                        r = s[s.length - 1];
                    if (r && r.end > l) try {
                        await u.remove(l, Math.max(r.end, n), i)
                    } catch {}
                }
        }
    };
    var ka = t => Uint8Array.from(t, e => e.charCodeAt(0));

    function Io(t) {
        let e = 0;
        for (let i of t) e += i.byteLength;
        let a = new Uint8Array(e),
            n = 0;
        for (let i of t) a.set(i, n), n += i.byteLength;
        return a
    }

    function et(t, ...e) {
        let a = Io(e),
            n = new Uint8Array(8 + a.byteLength);
        return new DataView(n.buffer).setUint32(0, n.byteLength), n.set(ka(t), 4), n.set(a, 8), n
    }
    var Tt = class {
            constructor() {
                f(this, "a", [])
            }
            u8(e) {
                return this.a.push(e & 255), this
            }
            u16(e) {
                return this.a.push(e >> 8 & 255, e & 255), this
            }
            u32(e) {
                return this.a.push(e >>> 24 & 255, e >>> 16 & 255, e >>> 8 & 255, e & 255), this
            }
            i32(e) {
                return this.u32(e | 0)
            }
            u64(e) {
                return this.u32(Math.floor(e / 4294967296)).u32(e >>> 0)
            }
            zeros(e) {
                for (let a = 0; a < e; a++) this.a.push(0);
                return this
            }
            bytes(e) {
                for (let a = 0; a < e.length; a++) this.a.push(e[a]);
                return this
            }
            done() {
                return Uint8Array.from(this.a)
            }
        },
        mp = [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824];

    function pp(t) {
        let e = t.info.id,
            a = t.handler === "vide",
            n = et("ftyp", new Tt().bytes(ka("iso5")).u32(512).bytes(ka("iso5")).bytes(ka("iso6")).bytes(ka("mp41")).done()),
            i = et("mvhd", new Tt().u32(0).u32(0).u32(0).u32(1e3).u32(0).u32(65536).u16(256).u16(0).zeros(8).bytes(mp.flatMap(b => [b >>> 24 & 255, b >>> 16 & 255, b >>> 8 & 255, b & 255])).zeros(24).u32(e + 1).done()),
            l = et("tkhd", new Tt().u32(3).u32(0).u32(0).u32(e).u32(0).u32(0).zeros(8).u16(0).u16(0).u16(a ? 0 : 256).u16(0).bytes((a && t.matrix ? t.matrix : mp).flatMap(b => [b >>> 24 & 255, b >>> 16 & 255, b >>> 8 & 255, b & 255])).u32(a ? t.tkhdWidth : 0).u32(a ? t.tkhdHeight : 0).done()),
            u = et("mdhd", new Tt().u32(0).u32(0).u32(0).u32(t.info.timescale).u32(0).u16(t.language).u16(0).done()),
            s = et("hdlr", new Tt().u32(0).u32(0).bytes(ka(t.handler)).zeros(12).bytes(ka(a ? "VideoHandler" : "SoundHandler")).u8(0).done()),
            r = a ? et("vmhd", new Tt().u32(1).u16(0).zeros(6).done()) : et("smhd", new Tt().u32(0).u16(0).u16(0).done()),
            o = et("dinf", et("dref", new Tt().u32(0).u32(1).done(), et("url ", new Tt().u32(1).done()))),
            d = b => et(b, new Tt().u32(0).u32(0).done()),
            h = et("stbl", t.stsdRaw, d("stts"), d("stsc"), et("stsz", new Tt().u32(0).u32(0).u32(0).done()), d("stco")),
            c = et("trak", l, et("mdia", u, s, et("minf", r, o, h))),
            p = et("mvex", et("trex", new Tt().u32(0).u32(e).u32(1).u32(0).u32(0).u32(0).done()));
        return Io([n, et("moov", i, c, p)])
    }
    var Fv = 33554432,
        Pv = 16842752;

    function yp(t, e, a, n, i) {
        let l = t.index,
            u = n - a;
        if (i.length !== u) throw new Error(`\u6837\u672C\u6570\u91CF\u4E0D\u4E00\u81F4\uFF1A${i.length} / ${u}`);
        let s = c => {
                let p = new Tt().u32(16781057).u32(u).i32(c);
                for (let b = 0; b < u; b++) {
                    let g = a + b;
                    p.u32(l.dur[g]).u32(l.size[g]).u32(l.isSync(g) ? Fv : Pv).i32(l.cts[g])
                }
                return et("moof", et("mfhd", new Tt().u32(0).u32(e).done()), et("traf", et("tfhd", new Tt().u32(131072).u32(t.info.id).done()), et("tfdt", new Tt().u32(16777216).u64(l.dts[a]).done()), et("trun", p.done())))
            },
            r = s(0),
            o = s(r.byteLength + 8),
            d = 0;
        for (let c of i) d += c.data.byteLength;
        let h = new Uint8Array(8);
        return new DataView(h.buffer).setUint32(0, 8 + d), h.set(ka("mdat"), 4), Io([o, h, ...i.map(c => c.data)])
    }
    var Xu = class {
        constructor(e, a) {
            f(this, "sb", e);
            f(this, "name", a);
            f(this, "q", []);
            f(this, "busy", null);
            f(this, "dead", !1);
            f(this, "aborting", !1);
            f(this, "idleWaiters", []);
            f(this, "appendedBytes", 0);
            f(this, "quotaErrors", 0);
            f(this, "onEnd", () => {
                if (this.aborting) {
                    this.aborting = !1, this.pump();
                    return
                }
                let e = this.busy;
                this.busy = null, e && e.resolve(), this.pump()
            });
            f(this, "onErr", () => {
                let e = this.busy;
                this.busy = null, e && e.reject(new k("sourcebuffer-error", `${this.name} SourceBuffer \u62A5\u544A\u9519\u8BEF`, !1)), this.pump()
            });
            e.addEventListener("updateend", this.onEnd), e.addEventListener("error", this.onErr)
        }
        get pending() {
            return this.q.length + (this.busy ? 1 : 0)
        }
        append(e, a = 0) {
            return this.enqueue((n, i) => ({
                kind: "append",
                data: e,
                resolve: n,
                reject: i,
                token: a
            }))
        }
        remove(e, a, n = 0) {
            return this.enqueue((i, l) => ({
                kind: "remove",
                start: e,
                end: a,
                resolve: i,
                reject: l,
                token: n
            }))
        }
        setTimestampOffset(e, a = 0) {
            return this.enqueue((n, i) => ({
                kind: "offset",
                value: e,
                resolve: n,
                reject: i,
                token: a
            }))
        }
        enqueue(e) {
            return this.dead ? Promise.reject(new k("destroyed", "\u961F\u5217\u5DF2\u9500\u6BC1")) : new Promise((a, n) => {
                this.q.push(e(a, n)), this.pump()
            })
        }
        pump() {
            if (this.dead || this.busy || this.sb.updating || this.aborting) return;
            let e = this.q.shift();
            if (!e) {
                this.idleWaiters.splice(0).forEach(n => n());
                return
            }
            this.busy = e;
            try {
                e.kind === "append" ? (this.sb.appendBuffer(e.data), this.appendedBytes += e.data.byteLength) : e.kind === "remove" ? this.sb.remove(e.start, e.end) : (this.sb.timestampOffset = e.value, this.busy = null, e.resolve(), this.pump())
            } catch (a) {
                this.busy = null;
                let n = a?.name;
                n === "QuotaExceededError" && this.quotaErrors++, e.reject(new k(n === "QuotaExceededError" ? "quota-exceeded" : "append-failed", `${this.name} ${e.kind} \u5931\u8D25\uFF1A${a?.message||n}`, n === "QuotaExceededError")), this.pump()
            }
        }
        dropPending(e) {
            let a = [];
            for (let n of this.q) n.token < e ? n.reject(new k("aborted", "\u5DF2\u88AB\u65B0\u7684 Seek \u53D6\u4EE3")) : a.push(n);
            this.q = a
        }
        abortCurrent() {
            try {
                this.sb.updating && (this.sb.abort(), this.aborting = !0)
            } catch {}
            let e = this.busy;
            this.busy = null, e && e.reject(new k("aborted", "\u5DF2\u88AB\u65B0\u7684 Seek \u53D6\u4EE3"))
        }
        whenIdle() {
            return !this.busy && !this.q.length && !this.sb.updating && !this.aborting ? Promise.resolve() : new Promise(e => this.idleWaiters.push(e))
        }
        ranges() {
            let e = [];
            try {
                for (let a = 0; a < this.sb.buffered.length; a++) e.push({
                    start: this.sb.buffered.start(a),
                    end: this.sb.buffered.end(a)
                })
            } catch {}
            return e
        }
        destroy() {
            if (this.dead) return;
            this.dead = !0;
            let e = new k("destroyed", "\u961F\u5217\u5DF2\u9500\u6BC1");
            for (let a of this.q) a.reject(e);
            this.q = [], this.busy && (this.busy.reject(e), this.busy = null), this.sb.removeEventListener("updateend", this.onEnd), this.sb.removeEventListener("error", this.onErr), this.idleWaiters.splice(0).forEach(a => a())
        }
    };
    var tc = t => new Promise(e => setTimeout(e, t)),
        Zu = class {
            constructor(e) {
                f(this, "d", e);
                f(this, "type", "mse");
                f(this, "video", null);
                f(this, "ms", null);
                f(this, "url", "");
                f(this, "opened");
                f(this, "listeners", []);
                f(this, "cursors", []);
                f(this, "buf");
                f(this, "fillGen", 0);
                f(this, "pumping", !1);
                f(this, "pumpAgain", !1);
                f(this, "timer", null);
                f(this, "destroyed", !1);
                f(this, "latestSeek", 0);
                f(this, "firstFrameSent", !1);
                f(this, "failures", 0);
                f(this, "ended", !1);
                f(this, "tickCount", 0);
                f(this, "volume", 1);
                f(this, "muted", !1);
                f(this, "rate", 1)
            }
            on(e, a, n) {
                e.addEventListener(a, n), this.listeners.push([e, a, n])
            }
            prepare(e) {
                let a = document.createElement("video");
                a.className = "gpp-video", a.playsInline = !0, a.preload = "auto", a.controls = !1, a.setAttribute("disablepictureinpicture", ""), a.setAttribute("controlslist", "nodownload noremoteplayback"), e.appendChild(a), this.video = a;
                let n = globalThis.ManagedMediaSource || MediaSource,
                    i = new n;
                this.ms = i, this.opened = new Promise((u, s) => {
                    let r = setTimeout(() => s(new k("mse-open-timeout", "MediaSource \u672A\u80FD\u6253\u5F00", !0)), 1e4);
                    this.on(i, "sourceopen", () => {
                        clearTimeout(r), u()
                    })
                }), this.opened.catch(() => {}), this.url = URL.createObjectURL(i), a.src = this.url;
                let l = this.d.events;
                this.on(a, "waiting", () => {
                    a.seeking || l.onWaiting("waiting")
                }), this.on(a, "playing", () => {
                    this.ended = !1, l.onPlaying()
                }), this.on(a, "pause", () => {
                    !a.ended && !this.destroyed && l.onPaused()
                }), this.on(a, "ended", () => {
                    this.ended = !0, l.onEnded()
                }), this.on(a, "loadeddata", () => this.sendFirstFrame()), this.on(a, "canplay", () => this.sendFirstFrame()), this.on(a, "error", () => {
                    let u = a.error;
                    if (!u || this.destroyed) return;
                    let s = u.code;
                    s !== 1 && (this.d.diagnostics.metrics.decodeFailures++, l.onError(new k(s === 4 ? "codec-unsupported" : s === 3 ? "decode-error" : "media-error", `\u5A92\u4F53\u5143\u7D20\u9519\u8BEF (code ${s})${u.message?"\uFF1A"+u.message:""}`, s !== 4, u), !0))
                })
            }
            sendFirstFrame() {
                this.firstFrameSent || !this.video || this.video.readyState < 2 || (this.firstFrameSent = !0, this.d.events.onFirstFrame())
            }
            async init(e) {
                let {
                    plan: a,
                    demuxer: n
                } = this.d;
                if (!this.video || !this.ms) throw new k("not-prepared", "MSE \u540E\u7AEF\u5C1A\u672A prepare");
                await this.opened;
                let i = this.ms,
                    l = [];
                if (a.videoTrackId !== void 0 && l.push(n.getTrack(a.videoTrackId)), a.audioTrackId !== void 0 && l.push(n.getTrack(a.audioTrackId)), !l.length) throw new k("no-playable-track", "\u6CA1\u6709\u53EF\u64AD\u653E\u7684\u8F68\u9053");
                let u = l.reduce((r, o) => r + (o.info.bitrate || 0), 0) || n.info.fileSize * 8 / Math.max(1, n.info.duration);
                this.buf = new Qu({
                    bitrate: u,
                    memoryGB: this.d.memoryGB
                });
                let MSEc = globalThis.ManagedMediaSource || MediaSource,
                    sbs = [];
                for (let r of l) {
                    let o = Jo(r.info);
                    if (!MSEc.isTypeSupported(o)) throw new k("codec-unsupported", `MSE \u4E0D\u652F\u6301 ${o}`, !1);
                    sbs.push({
                        r,
                        q: new Xu(i.addSourceBuffer(o), r.info.kind)
                    })
                }
                for (let {
                        r,
                        q: h
                    } of sbs) await h.append(pp(r)), await h.setTimestampOffset(r.time.timestampOffset), this.cursors.push({
                    track: r,
                    q: h,
                    next: 0,
                    appendedEnd: 0,
                    seq: 0,
                    fragments: 0
                })
                if (isFinite(n.info.duration) && n.info.duration > 0) try {
                    i.duration = n.info.duration
                } catch {}
                this.d.events.onMetadata?.();
                let s = Math.max(0, Math.min(e, Math.max(0, n.info.duration - .1)));
                this.position(s), this.timer = setInterval(() => this.tick(), 250), this.video.volume = this.volume, this.video.muted = this.muted, s > 0 && (this.video.currentTime = s), this.kick(), await this.waitForData(s, 25e3, () => this.destroyed)
            }
            position(e) {
                let a = this.cursors.find(i => i.track.info.kind === "video"),
                    n = a ? Ma.locate(a.track, e) : null;
                for (let i of this.cursors) {
                    let l = i === a ? n : Ma.locateAt(i.track, n ? Math.min(n.time, e) : e);
                    i.next = l.index, i.appendedEnd = Math.max(0, l.time)
                }
            }
            async waitForData(e, a, n) {
                let i = this.video,
                    l = Date.now();
                for (;;) {
                    if (n() || i.readyState >= 2 && this.isBuffered(i.currentTime || e)) return;
                    if (Date.now() - l > a) throw new k("data-timeout", `\u7B49\u5F85\u5A92\u4F53\u6570\u636E\u8D85\u8FC7 ${Math.round(a/1e3)} \u79D2`, !0);
                    await tc(40)
                }
            }
            isBuffered(e, a = .05) {
                return this.cursors.length ? this.cursors.every(n => n.q.ranges().some(i => e >= i.start - .1 && e < i.end - a)) : !1
            }
            kick() {
                this.destroyed || this.pump()
            }
            async pump() {
                if (this.pumping) {
                    this.pumpAgain = !0;
                    return
                }
                this.pumping = !0;
                try {
                    do this.pumpAgain = !1, await this.pumpOnce(); while (this.pumpAgain && !this.destroyed)
                } finally {
                    this.pumping = !1
                }
            }
            async pumpOnce() {
                let e = this.fillGen,
                    a = this.video,
                    n = this.ms;
                if (!(!a || !n)) {
                    for (; !this.destroyed && e === this.fillGen;) {
                        let i = a.currentTime,
                            l = this.cursors.filter(r => r.next < r.track.index.count && r.appendedEnd - i < this.buf.aheadSec);
                        if (!l.length) break;
                        let u = l.reduce((r, o) => r.appendedEnd <= o.appendedEnd ? r : o),
                            s = u.appendedEnd - i;
                        try {
                            await this.appendNext(u, e, s < 4 ? 1 : 3), this.failures = 0, this.buf.relax()
                        } catch (r) {
                            if (this.destroyed || e !== this.fillGen || Ea(r) || r instanceof k && (r.code === "aborted" || r.code === "destroyed")) return;
                            if (r instanceof k && r.code === "quota-exceeded") {
                                this.buf.onQuotaExceeded(), await this.buf.evictBehind(this.cursors.map(h => h.q), a.currentTime, e);
                                continue
                            }
                            let o = !(r instanceof k) || r.retriable || r.retriable === !0,
                                d = r instanceof k ? r : new k("network-error", String(r?.message || r), !0, r);
                            if (!o || ++this.failures > 3) {
                                this.d.events.onError(d, !0);
                                return
                            }
                            this.d.events.onError(d, !1), await tc(500 * this.failures)
                        }
                    }!this.destroyed && e === this.fillGen && this.maybeEnd()
                }
            }
            async appendNext(e, a, n) {
                let i = e.track.index,
                    l = e.next,
                    u = e.fragments < 2 ? 1 : 2,
                    s = i.spanEnd(l, u, 2 * 1024 * 1024, e.track.time),
                    pfx = this.prefetchAhead(e, i, s),
                    r = await this.d.demuxer.readSamples(e.track.info.id, l, s, {
                        priority: n,
                        generation: this.d.session.seekGeneration,
                        signal: this.d.session.signal
                    });
                if (this.destroyed || a !== this.fillGen) return;
                let o = yp(e.track, ++e.seq, l, s, r);
                if (await e.q.append(o, a), this.destroyed || a !== this.fillGen) return;
                e.next = s, e.fragments++;
                let d = s - 1;
                e.appendedEnd = e.track.time.toSec(i.dts[d] + i.dur[d]), this.sendFirstFrame()
            }
            prefetchAhead(e, i, s) {
                if (e.track.info.kind !== "video" || s >= i.count) return;
                let a = this.d.session.seekGeneration,
                    n = i.spanEnd(s, 4, 12 * 1024 * 1024, e.track.time),
                    c = e.pfTo > s && e.pfFrom <= s,
                    l = c ? e.pfTo : s;
                n > l && (this.d.demuxer.prefetchSamples(e.track.info.id, l, n, 4, a), e.pfFrom = c ? e.pfFrom : s, e.pfTo = n)
            }
            maybeEnd() {
                let e = this.ms;
                if (!(!e || e.readyState !== "open") && this.cursors.every(a => a.next >= a.track.index.count) && this.cursors.every(a => !a.q.sb.updating && a.q.pending === 0)) try {
                    e.endOfStream()
                } catch {}
            }
            tick() {
                let e = this.video;
                if (!(!e || this.destroyed)) {
                    if (this.tickCount++, !e.seeking && e.readyState < 3 && e.buffered.length)
                        for (let a = 0; a < e.buffered.length; a++) {
                            let n = e.buffered.start(a),
                                i = e.buffered.end(a);
                            if (e.currentTime < n && n - e.currentTime < .5 && i - n > .1) {
                                e.currentTime = n + .001;
                                break
                            }
                        }
                    if (!this.noRender && !e.paused && !e.seeking && e.currentTime > 1.5 && this.tickCount % 4 === 0 && this.cursors.some(a => a.track.info.kind === "video")) {
                        let a = e.getVideoPlaybackQuality ? e.getVideoPlaybackQuality() : null;
                        a && a.totalVideoFrames === 0 && (this.noRender = !0, this.d.events.onError(new k("video-not-rendered", "MSE 只有声音、没有画面：浏览器没有解出任何视频帧（常见于硬件解码器不支持该视频的编码配置）。", !1), !0))
                    }
                    this.tickCount % 8 === 0 && !e.seeking && this.buf.evictBehind(this.cursors.map(a => a.q), e.currentTime, this.fillGen), this.kick()
                }
            }
            async play() {
                if (!this.video) throw new k("not-prepared", "\u64AD\u653E\u5668\u672A\u5C31\u7EEA");
                return this.ended && (this.ended = !1, await this.seek(0, this.d.session.bumpSeek())), this.video.play()
            }
            pause() {
                this.video?.pause()
            }
            async seek(e, a) {
                let n = this.video;
                if (!n || this.destroyed || !this.cursors.length) return;
                this.latestSeek = a;
                let i = () => this.destroyed || a !== this.latestSeek || !this.d.session.isCurrentSeek(a),
                    l = this.d.demuxer.info.duration,
                    u = Math.max(0, Math.min(e, Math.max(0, l - .05)));
                this.fillGen++, this.d.loader.cancelObsolete(a);
                for (let d of this.cursors) d.q.dropPending(this.fillGen);
                let s = Math.min(...this.cursors.map(d => d.appendedEnd));
                if (this.cursors.every(d => d.q.ranges().some(h => u >= h.start - .1 && u < h.end - .05 && h.end >= s - .5))) n.currentTime = u;
                else {
                    for (let h of this.cursors) h.q.abortCurrent();
                    if (await Promise.all(this.cursors.map(h => h.q.whenIdle())), i()) return;
                    let d = isFinite(l) && l > 0 ? l : 1e9;
                    try {
                        await Promise.all(this.cursors.map(h => h.q.ranges().length ? h.q.remove(0, d, this.fillGen) : Promise.resolve()))
                    } catch (h) {
                        if (i()) return;
                        throw h
                    }
                    if (i()) return;
                    this.position(u), this.ended = !1, n.currentTime = u
                }
                this.fillGen++, this.kick();
                let o = Date.now();
                for (;;) {
                    if (i()) return;
                    if (n.ended || !n.seeking && n.readyState >= 2 && (this.isBuffered(u) || u >= l - .1 && this.isBuffered(u - .1))) break; // 跳到末尾时目标点恰好在缓冲区边界上
                    if (Date.now() - o > 2e4) throw new k("seek-timeout", "Seek \u8D85\u65F6\uFF08\u6570\u636E\u672A\u80FD\u53CA\u65F6\u5230\u8FBE\uFF09", !0);
                    await tc(30)
                }
                this.d.events.onSeeked(a)
            }
            setVolume(e) {
                this.volume = e, this.video && (this.video.volume = e)
            }
            setMuted(e) {
                this.muted = e, this.video && (this.video.muted = e)
            }
            setPlaybackRate(e) {
                this.rate = e, this.video && (this.video.playbackRate = e)
            }
            getCurrentTime() {
                return this.video?.currentTime ?? 0
            }
            getBuffered() {
                let e = this.video,
                    a = [];
                if (!e) return a;
                try {
                    for (let n = 0; n < e.buffered.length; n++) a.push({
                        start: e.buffered.start(n),
                        end: e.buffered.end(n)
                    })
                } catch {}
                return a
            }
            getStats() {
                let e = this.video,
                    a = e && e.getVideoPlaybackQuality?.() || null;
                return {
                    backend: "mse",
                    aheadTargetSec: Math.round(this.buf?.aheadSec ?? 0),
                    behindSec: this.buf?.behindSec ?? 0,
                    appendedBytes: this.cursors.reduce((n, i) => n + i.q.appendedBytes, 0),
                    fragments: this.cursors.reduce((n, i) => n + i.fragments, 0),
                    quotaErrors: this.cursors.reduce((n, i) => n + i.q.quotaErrors, 0),
                    readyState: e?.readyState ?? -1,
                    droppedFrames: a ? a.droppedVideoFrames : 0,
                    rate: this.rate
                }
            }
            async destroy() {
                if (this.destroyed) return;
                this.destroyed = !0, this.fillGen++, this.timer && (clearInterval(this.timer), this.timer = null);
                for (let [n, i, l] of this.listeners) n.removeEventListener(i, l);
                this.listeners = [];
                for (let n of this.cursors) n.q.destroy();
                let e = this.video,
                    a = this.ms;
                try {
                    e?.pause()
                } catch {}
                if (a && a.readyState === "open")
                    for (let n of this.cursors) try {
                        a.removeSourceBuffer(n.q.sb)
                    } catch {}
                if (e) {
                    try {
                        e.removeAttribute("src"), e.load()
                    } catch {}
                    e.remove()
                }
                this.url && (URL.revokeObjectURL(this.url), this.url = ""), this.cursors = [], this.video = null, this.ms = null
            }
        };
    var Ku = class {
        constructor(e, a, n = globalThis.AudioDecoder) {
            f(this, "sink", e);
            f(this, "onError", a);
            f(this, "Ctor", n);
            f(this, "decoder", null);
            f(this, "cfg", null);
            f(this, "dropBefore", -1 / 0);
            f(this, "live", 0);
            f(this, "closedData", 0);
            f(this, "decodeErrors", 0);
            f(this, "closed", !1)
        }
        async configure(e) {
            if (this.cfg = e, !(await this.Ctor.isConfigSupported(e)).supported) throw new k("codec-unsupported", `WebCodecs \u4E0D\u652F\u6301\u97F3\u9891\u914D\u7F6E ${e.codec}`, !1);
            this.create()
        }
        create() {
            this.decoder = new this.Ctor({
                output: e => {
                    if (this.live++, this.closed || e.timestamp + (e.duration || 0) < this.dropBefore) {
                        try {
                            e.close()
                        } finally {
                            this.live--, this.closedData++
                        }
                        return
                    }
                    try {
                        this.sink(e)
                    } finally {
                        this.live--, this.closedData++
                    }
                },
                error: e => {
                    this.decodeErrors++, this.onError(new k("decode-error", `AudioDecoder \u9519\u8BEF\uFF1A${e.message}`, !0, e))
                }
            }), this.decoder.configure(this.cfg)
        }
        get queueSize() {
            return this.decoder ? this.decoder.decodeQueueSize : 0
        }
        decode(e) {
            if (!this.decoder || this.decoder.state !== "configured") return;
            if (this.adts) {
                let a = e.byteLength,
                    n = new Uint8Array(7 + a),
                    i = 7 + a,
                    l = this.adts;
                e.copyTo(n.subarray(7)), n[0] = 255, n[1] = 241, n[2] = (l.profile & 3) << 6 | l.sfi << 2 | l.ch >> 2 & 1, n[3] = (l.ch & 3) << 6 | i >> 11 & 3, n[4] = i >> 3 & 255, n[5] = (i & 7) << 5 | 31, n[6] = 252, e = new EncodedAudioChunk({
                    type: "key",
                    timestamp: e.timestamp,
                    duration: e.duration,
                    data: n
                })
            }
            this.decoder.decode(e)
        }
        switchToAdts() {
            let e = this.cfg && this.cfg.description;
            if (this.adts || !e || e.length < 2) return !1;
            let a = e[0] >> 3,
                n = (e[0] & 7) << 1 | e[1] >> 7,
                i = e[1] >> 3 & 15;
            if (a < 1 || a > 4 || n > 12 || i < 1 || i > 7) return !1;
            this.adts = {
                profile: a - 1,
                sfi: n,
                ch: i
            };
            let l = {
                ...this.cfg
            };
            return delete l.description, this.cfg = l, !0
        }
        async flush() {
            this.decoder && this.decoder.state === "configured" && await this.decoder.flush()
        }
        reset(e) {
            if (this.dropBefore = e * 1e6, !this.closed) try {
                this.decoder && this.decoder.state !== "closed" ? (this.decoder.reset(), this.decoder.configure(this.cfg)) : this.create()
            } catch {
                try {
                    this.decoder?.close()
                } catch {}
                this.create()
            }
        }
        close() {
            if (!this.closed) {
                this.closed = !0;
                try {
                    this.decoder && this.decoder.state !== "closed" && this.decoder.close()
                } catch {}
                this.decoder = null
            }
        }
    };
    var Wi = class {
            constructor() {
                f(this, "base", 0);
                f(this, "at", 0);
                f(this, "rate", 1);
                f(this, "running", !1)
            }
            now() {
                return this.running ? this.base + (performance.now() - this.at) / 1e3 * this.rate : this.base
            }
            start(e) {
                this.base = e, this.at = performance.now(), this.running = !0
            }
            hold() {
                this.base = this.now(), this.running = !1
            }
            setRate(e) {
                let a = this.now();
                this.rate = e, this.base = a, this.at = performance.now()
            }
            seekTo(e) {
                this.base = e, this.at = performance.now()
            }
        },
        $v = .5,
        Ju = class {
            constructor() {
                f(this, "ctx");
                f(this, "gain");
                f(this, "queue", []);
                f(this, "scheduled", new Set);
                f(this, "anchorCtx", 0);
                f(this, "anchorMedia", 0);
                f(this, "rate", 1);
                f(this, "running", !1);
                f(this, "pausedAt", 0);
                f(this, "timer", null);
                f(this, "closed", !1);
                f(this, "liveAudioData", 0);
                f(this, "closedAudioData", 0);
                f(this, "dropped", 0);
                let e = globalThis.AudioContext || globalThis.webkitAudioContext;
                this.ctx = new e({
                    latencyHint: "playback"
                }), this.gain = this.ctx.createGain(), this.gain.connect(this.ctx.destination), this.timer = setInterval(() => this.tick(), 50), this.setupUnlock()
            }
            setupUnlock() {
                // 手机浏览器要求在用户手势里恢复 AudioContext：创建时往往是 suspended。任何一次点击 / 触摸都会解锁；切回前台时也会尝试恢复
                this.unlockFn = () => {
                    this.closed || (this.ctx.state !== "running" ? this.ctx.resume().catch(() => {}) : this.removeUnlock())
                }, this.visFn = () => {
                    document.visibilityState === "visible" && !this.closed && this.ctx.state !== "running" && this.ctx.resume().catch(() => {})
                }, this.gestures = ["pointerdown", "touchend", "click", "keydown"], this.gestures.forEach(a => document.addEventListener(a, this.unlockFn, {
                    capture: !0,
                    passive: !0
                })), document.addEventListener("visibilitychange", this.visFn);
                try {
                    this.ctx.onstatechange = () => {
                        this.ctx.state === "running" && this.removeUnlock()
                    }
                } catch {}
            }
            removeUnlock() {
                this.gestures && this.gestures.forEach(a => document.removeEventListener(a, this.unlockFn, !0)), this.gestures = null
            }
            get ctxState() {
                return this.ctx ? this.ctx.state : "closed"
            }
            now() {
                return this.running ? this.anchorMedia + Math.max(0, this.ctx.currentTime - this.anchorCtx) * this.rate : this.pausedAt
            }
            async start(e) {
                if (!this.closed) {
                    try {
                        this.ctx.state !== "running" && await Promise.race([this.ctx.resume(), new Promise(a => setTimeout(a, 1500))])
                    } catch {}
                    this.stopScheduled(), this.anchorCtx = this.ctx.currentTime + .05, this.anchorMedia = e, this.pausedAt = e, this.running = !0, this.tick()
                }
            }
            hold() {
                this.running && (this.pausedAt = this.now(), this.running = !1, this.stopScheduled())
            }
            setRate(e) {
                let a = this.now(),
                    n = this.running;
                this.rate = e, n && (this.stopScheduled(), this.anchorCtx = this.ctx.currentTime + .02, this.anchorMedia = a)
            }
            setVolume(e, a) {
                this.gain.gain.value = a ? 0 : e
            }
            setPosition(e) {
                this.pausedAt = e, this.running && (this.stopScheduled(), this.anchorCtx = this.ctx.currentTime + .05, this.anchorMedia = e)
            }
            push(e) {
                this.liveAudioData++;
                try {
                    let a = e.numberOfFrames,
                        n = e.numberOfChannels;
                    if (this.closed || a === 0) return;
                    let i = this.ctx.createBuffer(n, a, e.sampleRate);
                    for (let l = 0; l < n; l++) {
                        let u = new Float32Array(a);
                        e.copyTo(u, {
                            planeIndex: l,
                            format: "f32-planar"
                        }), i.copyToChannel(u, l)
                    }
                    this.queue.push({
                        ts: e.timestamp / 1e6,
                        dur: a / e.sampleRate,
                        buf: i
                    })
                } finally {
                    e.close(), this.liveAudioData--, this.closedAudioData++
                }
                this.tick()
            }
            queuedSeconds() {
                let e = 0;
                for (let a of this.queue) e += a.dur;
                return e
            }
            lastQueuedEnd() {
                let e = this.queue[this.queue.length - 1];
                return e ? e.ts + e.dur : 0
            }
            flush() {
                this.queue = [], this.stopScheduled()
            }
            tick() {
                if (this.closed || !this.running) return;
                let e = this.ctx.currentTime;
                for (; this.queue.length;) {
                    let a = this.queue[0],
                        n = this.anchorCtx + (a.ts - this.anchorMedia) / this.rate;
                    if (n + a.dur / this.rate < e) {
                        this.queue.shift(), this.dropped++;
                        continue
                    }
                    if (n > e + $v) break;
                    this.queue.shift();
                    let l = this.ctx.createBufferSource();
                    l.buffer = a.buf, l.playbackRate.value = this.rate, l.connect(this.gain);
                    let u = {
                        node: l,
                        ts: a.ts
                    };
                    this.scheduled.add(u), l.onended = () => {
                        this.scheduled.delete(u);
                        try {
                            l.disconnect()
                        } catch {}
                    }, n >= e ? l.start(n) : l.start(e, (e - n) * this.rate)
                }
            }
            stopScheduled() {
                for (let e of this.scheduled) {
                    e.node.onended = null;
                    try {
                        e.node.stop()
                    } catch {}
                    try {
                        e.node.disconnect()
                    } catch {}
                }
                this.scheduled.clear()
            }
            async destroy() {
                if (!this.closed) {
                    this.closed = !0, this.removeUnlock(), this.visFn && document.removeEventListener("visibilitychange", this.visFn), this.timer && clearInterval(this.timer), this.timer = null, this.stopScheduled(), this.queue = [];
                    try {
                        this.gain.disconnect()
                    } catch {}
                    try {
                        await this.ctx.close()
                    } catch {}
                }
            }
        };
    var Fu = class {
        constructor(e, a, n, i, l) {
            f(this, "demuxer", e);
            f(this, "getGen", i);
            f(this, "signal", l);
            f(this, "v", null);
            f(this, "a", null);
            a !== void 0 && (this.v = {
                t: e.getTrack(a),
                next: 0
            }), n !== void 0 && (this.a = {
                t: e.getTrack(n),
                next: 0
            })
        }
        get hasVideo() {
            return !!this.v
        }
        get hasAudio() {
            return !!this.a
        }
        get videoEof() {
            return !this.v || this.v.next >= this.v.t.index.count
        }
        get audioEof() {
            return !this.a || this.a.next >= this.a.t.index.count
        }
        get videoTrack() {
            return this.v?.t
        }
        get audioTrack() {
            return this.a?.t
        }
        position(e) {
            let a = e;
            if (this.v) {
                let n = Ma.locate(this.v.t, e);
                this.v.next = n.index, a = n.time
            }
            return this.a && (this.a.next = Ma.locateAt(this.a.t, e).index), {
                videoStart: a
            }
        }
        spanInfo(t, e, a) {
            let n = t.index,
                i = 0;
            for (let l = e; l < a; l++) i += n.size[l];
            return {
                bytes: i,
                sec: a > e ? (n.dts[a - 1] + n.dur[a - 1] - n.dts[e]) / t.info.timescale : 0
            }
        }
        reserveVideo(e) {
            let a = this.v;
            if (!a || this.videoEof) return null;
            let n = a.next,
                i = Math.min(a.t.index.count, n + e);
            return a.next = i, {
                i: n,
                l: i
            }
        }
        reserveAudio(e) {
            let a = this.a;
            if (!a || this.audioEof) return null;
            let n = a.next,
                i = Math.min(a.t.index.count, n + e);
            return a.next = i, {
                i: n,
                l: i
            }
        }
        async readVideo(e, a, n) {
            let i = this.v;
            return (await this.demuxer.readSamples(i.t.info.id, e, a, {
                priority: n,
                generation: this.getGen(),
                signal: this.signal()
            })).map(l => new EncodedVideoChunk({
                type: l.isKeyFrame ? "key" : "delta",
                timestamp: Math.round(l.timestamp * 1e6),
                duration: Math.round(l.duration * 1e6),
                data: l.data
            }))
        }
        async readAudio(e, a, n) {
            let i = this.a;
            return (await this.demuxer.readSamples(i.t.info.id, e, a, {
                priority: n,
                generation: this.getGen(),
                signal: this.signal()
            })).map(l => new EncodedAudioChunk({
                type: "key",
                timestamp: Math.round(l.timestamp * 1e6),
                duration: Math.round(l.duration * 1e6),
                data: l.data
            }))
        }
        async nextVideo(e, a = 1) {
            let n = this.v;
            if (!n || this.videoEof) return [];
            let i = n.next,
                l = Math.min(n.t.index.count, i + e),
                u = await this.demuxer.readSamples(n.t.info.id, i, l, {
                    priority: a,
                    generation: this.getGen(),
                    signal: this.signal()
                });
            return n.next = Math.max(n.next, l), u.map(s => new EncodedVideoChunk({
                type: s.isKeyFrame ? "key" : "delta",
                timestamp: Math.round(s.timestamp * 1e6),
                duration: Math.round(s.duration * 1e6),
                data: s.data
            }))
        }
        async nextAudio(e, a = 1) {
            let n = this.a;
            if (!n || this.audioEof) return [];
            let i = n.next,
                l = Math.min(n.t.index.count, i + e),
                u = await this.demuxer.readSamples(n.t.info.id, i, l, {
                    priority: a,
                    generation: this.getGen(),
                    signal: this.signal()
                });
            return n.next = Math.max(n.next, l), u.map(s => new EncodedAudioChunk({
                type: "key",
                timestamp: Math.round(s.timestamp * 1e6),
                duration: Math.round(s.duration * 1e6),
                data: s.data
            }))
        }
    };
    var Pu = class {
        constructor(e, a, n, i, l = 150) {
            f(this, "clock", e);
            f(this, "vdm", a);
            f(this, "renderer", n);
            f(this, "hooks", i);
            f(this, "starveMs", l);
            f(this, "raf", 0);
            f(this, "interval", null);
            f(this, "starvedSince", 0);
            f(this, "starved", !1);
            f(this, "firstSent", !1);
            f(this, "needStill", !0);
            f(this, "presented", 0);
            f(this, "videoDone", !1);
            f(this, "stopped", !1);
            f(this, "onVis", () => this.restart());
            f(this, "loop", () => {
                this.stopped || (this.step(!0), this.raf = requestAnimationFrame(this.loop))
            });
            document.addEventListener("visibilitychange", this.onVis), this.restart()
        }
        restart() {
            this.stopped || (cancelAnimationFrame(this.raf), this.interval && (clearInterval(this.interval), this.interval = null), document.hidden ? this.interval = setInterval(() => this.step(!1), 250) : this.loop())
        }
        resetStill() {
            this.needStill = !0, this.starved = !1, this.starvedSince = 0, this.lastPts = null
        }
        step(e) {
            let a = this.vdm;
            if (!a) return;
            if (this.clock.running) {
                let i = this.clock.now(),
                    l = a.takeDue(i);
                if (l) {
                    this.lastPts = l.timestamp / 1e6;
                    try {
                        e && (this.renderer?.draw(l), this.presented++, this.sendFirst())
                    } finally {
                        a.release(l)
                    }
                    this.starvedSince = 0, this.starved && (this.starved = !1, this.hooks.onResumed())
                } else if (!this.videoDone && a.ready === 0) {
                    let u = performance.now();
                    this.starvedSince ? !this.starved && u - this.starvedSince > this.starveMs && (this.starved = !0, this.hooks.onStarved()) : this.starvedSince = u
                } else this.starved && a.ready > 0 && (this.starved = !1, this.starvedSince = 0, this.hooks.onResumed())
            } else if (this.needStill && a.ready > 0 && e) {
                let i = a.frames.shift();
                try {
                    this.lastPts = i.timestamp / 1e6, this.renderer?.draw(i), this.presented++, this.sendFirst()
                } finally {
                    a.release(i)
                }
                this.needStill = !1
            }
        }
        get hasFrame() {
            return (this.vdm?.ready ?? 0) > 0 || this.presented > 0
        }
        sendFirst() {
            this.firstSent || (this.firstSent = !0, this.hooks.onFirstFrame())
        }
        destroy() {
            this.stopped || (this.stopped = !0, cancelAnimationFrame(this.raf), this.interval && clearInterval(this.interval), document.removeEventListener("visibilitychange", this.onVis))
        }
    };
    var $u = class {
        constructor(e, a = 12, n = globalThis.VideoDecoder) {
            f(this, "onError", e);
            f(this, "maxFrames", a);
            f(this, "Ctor", n);
            f(this, "decoder", null);
            f(this, "cfg", null);
            f(this, "frames", []);
            f(this, "dropBefore", -1 / 0);
            f(this, "live", 0);
            f(this, "closedFrames", 0);
            f(this, "dropped", 0);
            f(this, "decodeErrors", 0);
            f(this, "fed", 0);
            f(this, "outN", 0);
            f(this, "firstFedAt", 0);
            f(this, "closed", !1)
        }
        async configure(e) {
            if (this.cfg = e, !(await this.Ctor.isConfigSupported(e)).supported) throw new k("codec-unsupported", `WebCodecs \u4E0D\u652F\u6301\u89C6\u9891\u914D\u7F6E ${e.codec}`, !1);
            this.create()
        }
        create() {
            this.decoder = new this.Ctor({
                output: e => this.onOutput(e),
                error: e => {
                    this.decodeErrors++, this.onError(new k("decode-error", `VideoDecoder \u9519\u8BEF\uFF1A${e.message}`, !0, e))
                }
            }), this.decoder.configure(this.cfg)
        }
        onOutput(e) {
            if (this.outN++, this.live++, this.closed || e.timestamp < this.dropBefore) {
                this.release(e), this.dropped += this.closed ? 0 : 1;
                return
            }
            for (this.frames.push(e); this.frames.length > this.maxFrames;) this.release(this.frames.shift()), this.dropped++
        }
        release(e) {
            try {
                e.close()
            } finally {
                this.live--, this.closedFrames++
            }
        }
        get queueSize() {
            return this.decoder ? this.decoder.decodeQueueSize : 0
        }
        get ready() {
            return this.frames.length
        }
        decode(e) {
            !this.decoder || this.decoder.state !== "configured" || (this.fed || (this.firstFedAt = Date.now()), this.fed++, this.decoder.decode(e))
        }
        async flush() {
            this.decoder && this.decoder.state === "configured" && await this.decoder.flush()
        }
        takeDue(e) {
            let a = e * 1e6,
                n = -1;
            for (let i = 0; i < this.frames.length && this.frames[i].timestamp <= a; i++) n = i;
            if (n < 0) return null;
            for (let i = 0; i < n; i++) this.release(this.frames.shift()), this.dropped++;
            return this.frames.shift()
        }
        peekTimestamp() {
            return this.frames.length ? this.frames[0].timestamp / 1e6 : null
        }
        clearFrames() {
            for (; this.frames.length;) this.release(this.frames.shift())
        }
        reset(e) {
            if (this.clearFrames(), this.dropBefore = e * 1e6, !this.closed) try {
                this.decoder && this.decoder.state !== "closed" ? (this.decoder.reset(), this.decoder.configure(this.cfg)) : this.create()
            } catch {
                try {
                    this.decoder?.close()
                } catch {}
                this.create()
            }
        }
        close() {
            if (!this.closed) {
                this.closed = !0, this.clearFrames();
                try {
                    this.decoder && this.decoder.state !== "closed" && this.decoder.close()
                } catch {}
                this.decoder = null
            }
        }
    };
    var Wu = class {
        constructor(e) {
            f(this, "canvas");
            f(this, "ctx");
            f(this, "frames", 0);
            this.canvas = document.createElement("canvas"), this.canvas.className = "gpp-video gpp-canvas", this.ctx = this.canvas.getContext("2d", {
                alpha: !1,
                desynchronized: !0
            }), e.appendChild(this.canvas)
        }
        draw(e) {
            let a = this.ctx;
            if (!a) return;
            let w = e.displayWidth || e.codedWidth,
                h = e.displayHeight || e.codedHeight,
                r = this.rot || 0,
                sw = r === 90 || r === 270,
                ow = sw ? h : w,
                oh = sw ? w : h,
                s = Math.min(1, 2560 / Math.max(ow, oh)),
                cw = Math.max(2, Math.round(ow * s)),
                ch = Math.max(2, Math.round(oh * s));
            if ((this.canvas.width !== cw || this.canvas.height !== ch) && (this.canvas.width = cw, this.canvas.height = ch), r === 0) a.drawImage(e, 0, 0, cw, ch);
            else {
                a.setTransform(1, 0, 0, 1, 0, 0), a.translate(cw / 2, ch / 2), a.rotate(r * Math.PI / 180);
                let dw = sw ? ch : cw,
                    dh = sw ? cw : ch;
                a.drawImage(e, -dw / 2, -dh / 2, dw, dh), a.setTransform(1, 0, 0, 1, 0, 0)
            }
            this.frames++
        }
        clear() {
            this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height)
        }
        destroy() {
            this.canvas.width = 0, this.canvas.height = 0, this.canvas.remove(), this.ctx = null
        }
    };
    var Iu = t => new Promise(e => setTimeout(e, t)),
        vp = 8,
        gp = 12,
        Wv = 3,
        ts = class {
            constructor(e) {
                f(this, "d", e);
                f(this, "type", "webcodecs");
                f(this, "container", null);
                f(this, "renderer", null);
                f(this, "audio", null);
                f(this, "clock", new Wi);
                f(this, "vdm", null);
                f(this, "adm", null);
                f(this, "adapter");
                f(this, "sync", null);
                f(this, "fillGen", 0);
                f(this, "destroyed", !1);
                f(this, "wantPlaying", !1);
                f(this, "held", !1);
                f(this, "position", 0);
                f(this, "duration", 0);
                f(this, "volume", 1);
                f(this, "muted", !1);
                f(this, "rate", 1);
                f(this, "timer", null);
                f(this, "firstFrame", !1);
                f(this, "ended", !1);
                f(this, "latestSeek", 0);
                f(this, "feedErrors", 0);
                f(this, "videoFlushed", !1);
                f(this, "audioFlushed", !1)
            }
            prepare(e) {
                if (this.container = e, this.d.plan.audioTrackId !== void 0) try {
                    this.audio = new Ju, this.clock = this.audio
                } catch {
                    this.audio = null
                }
            }
            async init(e) {
                let {
                    plan: a,
                    demuxer: n,
                    events: i
                } = this.d;
                if (!this.container) throw new k("not-prepared", "WebCodecs \u540E\u7AEF\u5C1A\u672A prepare");
                this.duration = n.info.duration, this.adapter = new Fu(n, a.videoTrackId, a.audioTrackId, () => this.d.session.seekGeneration, () => this.d.session.signal);
                let mob = typeof navigator < "u" && /Mobi|Android/i.test(navigator.userAgent || ""),
                    mem = typeof navigator < "u" && navigator.deviceMemory || 4;
                this.frameCap = mob ? 8 : gp, this.vqCap = Math.min(mob ? 16 : 40, Math.max(8, mem * 6)) * 1048576, this.vqTarget = 8, this.vPar = mob ? 2 : 3, this.fps = 30, this.vBytesPer = 4e5, this.vBatch = 8, this.vq = [], this.vqBytes = 0, this.vqSec = 0, this.aq = [], this.aqSec = 0, this.vPend = [], this.aPend = [], this.audioGen = 0, this.stalls = 0, this.resumeGoal = 1, this.adtsTried = !1, this.audioOff = !1, this.vEnd = 0;
                let l = o => {
                        this.d.diagnostics.metrics.decodeFailures++, i.onError(o, !0)
                    },
                    u = this.adapter.videoTrack;
                if (u) {
                    this.renderer = new Wu(this.container), this.renderer.rot = u.rotation || 0, this.vdm = new $u(l, this.frameCap + 8);
                    let o = u.info.codec;
                    this.fps = u.info.duration > 0 && u.index.count > 0 ? Math.max(1, u.index.count / u.info.duration) : 30, this.vBytesPer = Math.max(1e3, (u.info.bitrate || 4e6) / 8 / this.fps), this.vBatch = Math.max(4, Math.min(90, Math.round(4 * 1048576 / this.vBytesPer)));
                    let vc = {
                            codec: o.codec,
                            codedWidth: u.info.width,
                            codedHeight: u.info.height,
                            description: o.family === "h264" || o.family === "hevc" ? o.description : void 0,
                            optimizeForLatency: !0
                        },
                        hw = "no-preference";
                    try {
                        (await globalThis.VideoDecoder.isConfigSupported({
                            ...vc,
                            hardwareAcceleration: "prefer-hardware"
                        })).supported && (hw = "prefer-hardware")
                    } catch {}
                    this.hwMode = hw, await this.vdm.configure({
                        ...vc,
                        hardwareAcceleration: hw
                    })
                }
                let s = this.adapter.audioTrack;
                if (s && this.audio) {
                    let o = s.info.codec;
                    this.adm = new Ku(d => this.audio.push(d), o2 => this.onAudioError(o2)), await this.adm.configure({
                        codec: o.codec,
                        sampleRate: s.info.sampleRate || 44100,
                        numberOfChannels: s.info.channels || 2,
                        description: o.description
                    })
                }
                if (this.audio?.setVolume(this.volume, this.muted), !this.vdm && !this.adm) throw new k("no-playable-track", "\u6CA1\u6709\u53EF\u89E3\u7801\u7684\u8F68\u9053");
                this.sync = new Pu(this.clock, this.vdm, this.renderer, {
                    onFirstFrame: () => {
                        this.firstFrame || (this.firstFrame = !0, i.onFirstFrame())
                    },
                    onStarved: () => {
                        this.held = !0, this.stalls++, this.resumeGoal = Math.min(4, 1 + .5 * this.stalls), this.clock.hold(), this.rebaseToVideo(), i.onWaiting("starved")
                    },
                    onResumed: () => {}
                }), i.onMetadata?.(), this.positionTo(Math.max(0, Math.min(e, Math.max(0, this.duration - .1)))), this.timer = setInterval(() => this.tick(), 100), this.feed(this.fillGen);
                let r = Date.now();
                for (; !this.destroyed && !(this.vdm ? this.sync.presented > 0 || this.vdm.ready > 0 : this.audio.queuedSeconds() > .1);) {
                    if (this.vdm && this.vdm.fed > 0 && this.vdm.outN === 0 && Date.now() - this.vdm.firstFedAt > 6e3) throw new k("decode-stall", `视频解码器在 6 秒内没有解出任何画面（已送入 ${this.vdm.fed} 个样本）。这台设备可能不支持此视频编码配置（${u.info.codec.codec}）的 WebCodecs 解码。`, !1);
                    if (Date.now() - r > 25e3) throw new k("data-timeout", "\u7B49\u5F85\u9996\u5E27\u8D85\u8FC7 25 \u79D2", !0);
                    await Iu(30)
                }
                if (this.vdm) {
                    let w = Date.now();
                    for (; !this.destroyed && !this.videoSettled() && this.aheadSec() < .8 && Date.now() - w < 4e3;) await Iu(40)
                }!this.vdm && !this.firstFrame && (this.firstFrame = !0, i.onFirstFrame())
            }
            positionTo(e) {
                let {
                    videoStart: a
                } = this.adapter.position(e);
                this.position = e, this.resetQueues && this.resetQueues(), this.videoFlushed = this.audioFlushed = !1, this.vdm?.reset(e), this.adm?.reset(e), this.audio?.flush(), this.audio?.setPosition(e), this.clock instanceof Wi && this.clock.seekTo(e), this.sync?.resetStill()
            }
            resetQueues() {
                this.vq = [], this.vqBytes = 0, this.vqSec = 0, this.aq = [], this.aqSec = 0, this.vPend = [], this.aPend = [], this.audioGen = (this.audioGen || 0) + 1
            }
            videoSettled() {
                return !this.vdm || this.adapter.videoEof && !this.vPend.length && !this.vq.length
            }
            aheadSec() {
                return this.vdm ? (this.vdm.ready + this.vdm.queueSize) / (this.fps || 30) + Math.max(0, this.vqSec) : 0
            }
            readyToResume() {
                let e = this.vdm;
                if (!e) return !0;
                let a = this.videoSettled(),
                    n = Math.min(this.resumeGoal, Math.max(.5, this.vqCap / (this.vBytesPer * this.fps) * .7));
                return a && (e.ready > 0 || this.sync?.videoDone) || e.ready >= Math.min(3, this.frameCap) && this.aheadSec() >= n
            }
            rebaseToVideo() {
                let e = this.sync?.lastPts;
                e == null || !isFinite(e) || this.rebaseTo(Math.max(0, e))
            }
            rebaseTo(e) {
                this.position = e, this.audio ? (this.audio.flush(), this.audio.setPosition(e)) : this.clock instanceof Wi && this.clock.seekTo(e), this.resetAudio(e)
            }
            resetAudio(e) {
                !this.adm || !this.adapter.a || (this.audioGen++, this.aPend = [], this.aq = [], this.aqSec = 0, this.audioFlushed = !1, this.adm.reset(e), this.adapter.a.next = Ma.locateAt(this.adapter.audioTrack, e).index)
            }
            onAudioError(e) {
                if (!this.destroyed && !this.audioOff) {
                    if (!this.adtsTried && this.adm && this.adm.switchToAdts()) {
                        this.adtsTried = !0, this.d.events.onWarn?.("\u97F3\u9891\u89E3\u7801\u5668\u51FA\u9519\uFF0C\u5DF2\u6539\u7528 ADTS \u5C01\u88C5\u91CD\u8BD5\uFF1A" + String(e?.message || e)), this.audio?.flush(), this.resetAudio(this.currentTime());
                        return
                    }
                    this.disableAudio(e)
                }
            }
            disableAudio(e) {
                if (!this.audioOff) {
                    this.audioOff = !0, this.d.events.onWarn?.("\u97F3\u9891\u89E3\u7801\u5931\u8D25\uFF0C\u5DF2\u9759\u97F3\u64AD\u653E\u753B\u9762\uFF1A" + String(e?.message || e));
                    try {
                        this.adm?.close()
                    } catch {}
                    this.adm = null, this.audioGen++, this.aPend = [], this.aq = [], this.aqSec = 0, this.adapter.a = null, this.audio?.flush(), this.d.events.onAudioFailed?.(e)
                }
            }
            async feed(e) {
                let a = this.adapter;
                for (; !this.destroyed && e === this.fillGen;) {
                    let n = !1;
                    try {
                        let i = this.vdm,
                            l = this.adm,
                            u = this.audio;
                        if (i) {
                            let s = 0,
                                r = 0;
                            for (let o of this.vPend) s += o.bytes, r += o.sec;
                            for (; this.vPend.length < this.vPar && !a.videoEof && this.vqBytes + s < this.vqCap && this.vqSec + r < this.vqTarget;) {
                                let o = a.reserveVideo(this.vBatch);
                                if (!o) break;
                                let d = a.spanInfo(a.videoTrack, o.i, o.l),
                                    h = {
                                        i: o.i,
                                        l: o.l,
                                        bytes: d.bytes,
                                        sec: d.sec,
                                        done: !1,
                                        err: null,
                                        chunks: null
                                    },
                                    c = this.vqSec + (i.ready + i.queueSize) / this.fps < 1.5 && this.vPend.length === 0 ? 1 : 3;
                                h.p = a.readVideo(o.i, o.l, c).then(p => {
                                    h.chunks = p, h.done = !0
                                }, p => {
                                    h.err = p, h.done = !0
                                }), this.vPend.push(h), s += h.bytes, r += h.sec, n = !0
                            }
                            for (; this.vPend.length && this.vPend[0].done;) {
                                let o = this.vPend.shift();
                                if (o.err) throw a.v && (a.v.next = o.i), this.vPend.length = 0, o.err;
                                for (let d of o.chunks) this.vq.push(d), this.vqBytes += d.byteLength, this.vqSec += (d.duration || 0) / 1e6, this.vEnd = (d.timestamp + (d.duration || 0)) / 1e6;
                                n = !0
                            }
                            for (; this.vq.length && i.queueSize < vp && i.ready + i.queueSize < this.frameCap;) {
                                let o = this.vq.shift();
                                this.vqBytes -= o.byteLength, this.vqSec = Math.max(0, this.vqSec - (o.duration || 0) / 1e6), i.decode(o), n = !0
                            }
                            a.videoEof && !this.vPend.length && !this.vq.length && !this.videoFlushed && (this.videoFlushed = !0, i.flush().then(() => {
                                e === this.fillGen && this.sync && (this.sync.videoDone = !0)
                            }, () => {}))
                        }
                        if (l && u && !this.audioOff) {
                            let s = u.queuedSeconds() + this.aqSec;
                            if (!this.aPend.length && !a.audioEof && s < 4) {
                                let r = a.reserveAudio(48);
                                if (r) {
                                    let o = {
                                        i: r.i,
                                        gen: this.audioGen,
                                        done: !1,
                                        err: null,
                                        chunks: null
                                    };
                                    o.p = a.readAudio(r.i, r.l, s < .5 ? 1 : 3).then(d => {
                                        o.chunks = d, o.done = !0
                                    }, d => {
                                        o.err = d, o.done = !0
                                    }), this.aPend.push(o), n = !0
                                }
                            }
                            for (; this.aPend.length && this.aPend[0].done;) {
                                let r = this.aPend.shift();
                                if (r.gen !== this.audioGen) continue;
                                if (r.err) throw a.a && (a.a.next = r.i), this.aPend.length = 0, r.err;
                                for (let o of r.chunks) this.aq.push(o), this.aqSec += (o.duration || 0) / 1e6;
                                n = !0
                            }
                            for (; this.adm && this.aq.length && this.adm.queueSize < vp && u.queuedSeconds() < Wv;) {
                                let r = this.aq.shift();
                                this.aqSec = Math.max(0, this.aqSec - (r.duration || 0) / 1e6), this.adm.decode(r), n = !0
                            }
                            this.adm && a.audioEof && !this.aPend.length && !this.aq.length && !this.audioFlushed && (this.audioFlushed = !0, this.adm.flush().catch(() => {}))
                        }
                        this.feedErrors = 0
                    } catch (i) {
                        if (this.destroyed || e !== this.fillGen || Ea(i)) return;
                        let l = i instanceof k ? i : new k("network-error", String(i?.message || i), !0, i);
                        if (++this.feedErrors > 6 || !l.retriable) {
                            this.d.events.onError(l, !0);
                            return
                        }
                        this.d.events.onError(l, !1), await Iu(Math.min(3e3, 400 * this.feedErrors))
                    }
                    n || await Iu(15)
                }
            }
            tick() {
                if (this.destroyed) return;
                let e = this.currentTime();
                (this.wantPlaying && this.audio && !this.audioOff && this.audio.ctxState !== "running") ? (this.audioStuckSince || (this.audioStuckSince = Date.now()), !this.audioStuckWarned && Date.now() - this.audioStuckSince > 2500 && (this.audioStuckWarned = !0, this.d.events.onWarn?.("声音被浏览器暂停：轻点一下画面即可恢复声音（手机浏览器要求手势才能出声）。"))) : this.audioStuckSince = 0;
                if (this.held && this.wantPlaying) {
                    let a = !this.vdm || this.sync?.videoDone || this.readyToResume(),
                        n = !this.audio || this.audio.queuedSeconds() >= .25 || this.adapter.audioEof;
                    a && n && (this.held = !1, this.clock.start(this.position), this.sync && (this.sync.starved = !1), this.d.events.onPlaying())
                }
                this.clock.running && (this.position = e), this.wantPlaying && !this.held && this.adapter.videoEof && this.adapter.audioEof && e >= this.duration - .05 && !this.ended && (this.ended = !0, this.wantPlaying = !1, this.clock.hold(), this.d.events.onEnded()), !this.vdm && this.wantPlaying && this.adapter.audioEof && this.audio && this.audio.queuedSeconds() === 0 && !this.ended && e > 0 && (this.ended = !0, this.wantPlaying = !1, this.clock.hold(), this.d.events.onEnded())
            }
            currentTime() {
                return Math.min(this.clock.now(), this.duration || 1 / 0)
            }
            async play() {
                if (this.destroyed) throw new k("destroyed", "\u64AD\u653E\u5668\u5DF2\u5173\u95ED");
                this.ended && (this.ended = !1, await this.seek(0, this.d.session.bumpSeek())), this.wantPlaying = !0, this.held = !1, await this.clock.start(this.position), this.d.events.onPlaying()
            }
            pause() {
                this.wantPlaying = !1, this.position = this.currentTime(), this.clock.hold(), this.d.events.onPaused()
            }
            async seek(e, a) {
                if (this.destroyed) return;
                this.latestSeek = a;
                let n = () => this.destroyed || a !== this.latestSeek || !this.d.session.isCurrentSeek(a),
                    i = Math.max(0, Math.min(e, Math.max(0, this.duration - .05))),
                    l = this.wantPlaying;
                this.fillGen++, this.d.loader.cancelObsolete(a), this.clock.hold(), this.ended = !1, this.held = !1, this.positionTo(i);
                let u = this.fillGen;
                this.feed(u);
                let s = Date.now();
                for (; !n();) {
                    let r = !this.vdm || (this.sync?.presented ?? 0) > 0 && !this.sync.needStill || this.vdm.ready > 0 || this.adapter.videoEof,
                        o = !this.audio || this.audio.queuedSeconds() > .1 || this.adapter.audioEof;
                    if (r && o) break;
                    if (Date.now() - s > 2e4) throw new k("seek-timeout", "Seek \u8D85\u65F6\uFF08\u89E3\u7801\u6570\u636E\u672A\u80FD\u53CA\u65F6\u5C31\u7EEA\uFF09", !0);
                    await Iu(25)
                }
                n() || (l && await this.clock.start(i), this.d.events.onSeeked(a))
            }
            setVolume(e) {
                this.volume = e, this.audio?.setVolume(e, this.muted)
            }
            setMuted(e) {
                this.muted = e, this.audio?.setVolume(this.volume, e)
            }
            setPlaybackRate(e) {
                this.rate = e, this.clock.setRate(e)
            }
            getCurrentTime() {
                return this.currentTime()
            }
            getBuffered() {
                let e = this.currentTime(),
                    a = this.vdm ? e + this.aheadSec() : this.audio ? Math.max(e, this.audio.lastQueuedEnd()) : e;
                return a = Math.min(a, this.duration || a), a > e ? [{
                    start: e,
                    end: a
                }] : []
            }
            getStats() {
                return {
                    backend: "webcodecs",
                    videoQueue: this.vdm?.queueSize ?? 0,
                    readyFrames: this.vdm?.ready ?? 0,
                    liveVideoFrames: this.vdm?.live ?? 0,
                    closedVideoFrames: this.vdm?.closedFrames ?? 0,
                    droppedFrames: this.vdm?.dropped ?? 0,
                    liveAudioData: this.audio?.liveAudioData ?? 0,
                    closedAudioData: this.audio?.closedAudioData ?? 0,
                    audioQueueSec: Number((this.audio?.queuedSeconds() ?? 0).toFixed(2)),
                    presented: this.sync?.presented ?? 0,
                    rate: this.rate,
                    vqSec: Number(Math.max(0, this.vqSec || 0).toFixed(2)),
                    vqMB: Number(((this.vqBytes || 0) / 1048576).toFixed(1)),
                    pend: this.vPend?.length ?? 0,
                    stalls: this.stalls ?? 0,
                    goal: this.resumeGoal,
                    hw: this.hwMode,
                    audioCtx: this.audio ? this.audio.ctxState : "none",
                    vFed: this.vdm?.fed ?? 0,
                    vOut: this.vdm?.outN ?? 0,
                    rot: this.renderer?.rot ?? 0,
                    audioOff: !!this.audioOff,
                    adts: !!this.adm?.adts
                }
            }
            async destroy() {
                this.destroyed || (this.destroyed = !0, this.fillGen++, this.vq = [], this.aq = [], this.vPend = [], this.aPend = [], this.timer && clearInterval(this.timer), this.timer = null, this.sync?.destroy(), this.sync = null, this.clock.hold(), this.vdm?.close(), this.adm?.close(), this.renderer?.destroy(), await this.audio?.destroy(), this.vdm = null, this.adm = null, this.renderer = null, this.audio = null, this.container = null)
            }
        };
    var Ii = class Ii {
        static planFor(e, a) {
            let n = e.video,
                i = a === "mse" ? "mse" : "webcodecs",
                l = e.audioCandidates.find(r => r[i]),
                u = !!n && n[i],
                s = e.audioCandidates.length > 0;
            return u && (!s || l) ? {
                backend: a,
                mode: "full",
                videoTrackId: n.track.id,
                audioTrackId: l?.track.id,
                reasons: [],
                alternatives: e.plan.alternatives
            } : u && s && !l ? {
                backend: a,
                mode: "video-only",
                videoTrackId: n.track.id,
                reasons: ["\u97F3\u9891\u7F16\u7801\u5728\u8BE5\u540E\u7AEF\u4E0D\u53D7\u652F\u6301\uFF1A\u4EC5\u64AD\u653E\u753B\u9762"],
                alternatives: e.plan.alternatives
            } : !n && l ? {
                backend: a,
                mode: "full",
                audioTrackId: l.track.id,
                reasons: [],
                alternatives: e.plan.alternatives
            } : !u && l ? {
                backend: a,
                mode: "audio-only",
                audioTrackId: l.track.id,
                reasons: ["\u89C6\u9891\u7F16\u7801\u5728\u8BE5\u540E\u7AEF\u4E0D\u53D7\u652F\u6301\uFF1A\u4EC5\u64AD\u653E\u97F3\u9891"],
                alternatives: e.plan.alternatives
            } : null
        }
        static available(e) {
            return ["mse", "webcodecs"].filter(a => Ii.planFor(e, a)?.mode === "full")
        }
        static fallbackFor(e, a) {
            return Ii.available(e).find(n => n !== a) || ["mse", "webcodecs"].find(n => n !== a && Ii.planFor(e, n)) || null
        }
    };
    f(Ii, "defaultFactory", (e, a) => a.demuxer.stream ? a.demuxer.createBackend(a) : e === "mse" ? new Zu(a) : new ts(a));
    var Aa = Ii;
    var bp = 0,
        tl = class {
            constructor() {
                f(this, "id");
                f(this, "requestGeneration", 0);
                f(this, "seekGeneration", 0);
                f(this, "ctrl", new AbortController);
                f(this, "_active", !0);
                bp++, this.id = `ps${Date.now().toString(36)}${bp.toString(36)}${Math.floor(Math.random()*1679616).toString(36)}`
            }
            get active() {
                return this._active
            }
            get signal() {
                return this.ctrl.signal
            }
            bumpSeek() {
                return ++this.seekGeneration
            }
            bumpRequest() {
                return ++this.requestGeneration
            }
            guard() {
                let e = this.requestGeneration;
                return () => this._active && e === this.requestGeneration
            }
            isCurrentSeek(e) {
                return this._active && e === this.seekGeneration
            }
            invalidate() {
                this._active && (this._active = !1, this.ctrl.abort())
            }
        };

    function Iv(t, e, a) {
        if (t === "destroyed") return null;
        if (e === "CLOSE") return "destroyed";
        if (e === "OPEN") return "initializing";
        if (e === "UNSUPPORTED") return "unsupported";
        if ((e === "DECODE_ERROR" || e === "NETWORK_ERROR") && t !== "idle") return "error";
        if (e === "SWITCH_BACKEND" && t !== "idle") return "switching-backend";
        if (e === "RETRY") return t === "error" || t === "unsupported" ? "initializing" : null;
        switch (t) {
            case "idle":
                return null;
            case "initializing":
                return e === "LOAD_METADATA" ? "loading-metadata" : e === "METADATA_READY" ? "loading-first-frame" : null;
            case "loading-metadata":
                return e === "METADATA_READY" ? "loading-first-frame" : null;
            case "loading-first-frame":
                return e === "FIRST_FRAME" ? "ready" : e === "PLAY_STARTED" ? "playing" : e === "PAUSE" ? "paused" : e === "SEEK_START" ? "seeking" : null;
            case "ready":
                return e === "PLAY_STARTED" ? "playing" : e === "SEEK_START" ? "seeking" : e === "PAUSE" ? "paused" : null;
            case "playing":
                return e === "WAITING" ? "buffering" : e === "PAUSE" ? "paused" : e === "SEEK_START" ? "seeking" : e === "ENDED" ? "paused" : null;
            case "buffering":
                return e === "PLAY_STARTED" ? "playing" : e === "PAUSE" ? "paused" : e === "SEEK_START" ? "seeking" : e === "ENDED" ? "paused" : null;
            case "seeking":
                return e === "SEEK_DONE" ? a.wantPlay ? "playing" : "paused" : e === "SEEK_START" ? "seeking" : null;
            case "paused":
                return e === "PLAY_STARTED" ? "playing" : e === "SEEK_START" ? "seeking" : null;
            case "switching-backend":
                return e === "SWITCH_DONE" ? "loading-first-frame" : null;
            case "error":
            case "unsupported":
                return e === "SWITCH_BACKEND" ? "switching-backend" : null;
            default:
                return null
        }
    }
    var es = class {
        constructor(e) {
            f(this, "onChange", e);
            f(this, "state", "idle");
            f(this, "ctx", {
                wantPlay: !1
            });
            f(this, "ignored", [])
        }
        dispatch(e) {
            let a = Iv(this.state, e, this.ctx);
            if (a === null) return this.ignored.length > 50 && this.ignored.shift(), this.ignored.push(`${this.state}\xD7${e}`), this.state;
            if (a !== this.state) {
                let n = this.state;
                this.state = a, this.onChange(a, n, e)
            }
            return this.state
        }
    };
    var ec = (t, e, a) => Math.min(a, Math.max(e, t)),
        as = class {
            constructor(e = {}) {
                f(this, "session", new tl);
                f(this, "diag", new Pi(this.session.id));
                f(this, "machine");
                f(this, "backend", null);
                f(this, "loader", null);
                f(this, "deps", null);
                f(this, "seekMgr", null);
                f(this, "container", null);
                f(this, "source", null);
                f(this, "report", null);
                f(this, "plan", null);
                f(this, "info", null);
                f(this, "file", null);
                f(this, "error", null);
                f(this, "wantPlay", !1);
                f(this, "backendReady", !1);
                f(this, "pendingSeek", null);
                f(this, "lastTime", 0);
                f(this, "autoplayBlocked", !1);
                f(this, "notice", "");
                f(this, "warnings", []);
                f(this, "seekTarget", null);
                f(this, "slow", !1);
                f(this, "stateSince", Date.now());
                f(this, "volume", 1);
                f(this, "muted", !1);
                f(this, "rate", 1);
                f(this, "destroyed", !1);
                f(this, "listeners", new Set);
                f(this, "snap");
                f(this, "poll", null);
                f(this, "triedFallback", !1);
                f(this, "playingSeen", !1);
                f(this, "recoveries", 0);
                f(this, "opts");
                f(this, "factory");
                f(this, "ok", () => !1);
                f(this, "subscribe", e => (this.listeners.add(e), () => {
                    this.listeners.delete(e)
                }));
                f(this, "getSnapshot", () => this.snap);
                this.opts = e, this.factory = e.factory || Aa.defaultFactory, this.machine = new es(n => {
                    this.stateSince = Date.now(), this.slow = !1, this.diag.setState(n), n === "buffering" ? this.diag.bufferingStart() : this.diag.bufferingEnd(), this.notify()
                });
                let a = e.storage === void 0 ? Sp() : e.storage;
                if (a) {
                    let n = parseFloat(a.getItem("gp_pv_vol") || "");
                    isFinite(n) && (this.volume = ec(n, 0, 1)), this.muted = a.getItem("gp_pv_muted") === "1"
                }
                this.snap = this.buildSnapshot()
            }
            getState() {
                return this.machine.state
            }
            getDiagnostics() {
                return {
                    metrics: {
                        ...this.diag.metrics,
                        state: this.machine.state,
                        backend: this.backend?.type || this.diag.metrics.backend
                    },
                    network: this.loader ? this.loader.getStats() : {},
                    backendStats: this.backend?.getStats() || {},
                    trace: this.diag.trace.recent(40)
                }
            }
            buildSnapshot() {
                let e = this.backend && this.backendReady ? this.backend : null;
                return {
                    state: this.machine.state,
                    currentTime: this.seekTarget ?? (e ? e.getCurrentTime() : this.lastTime),
                    duration: this.info?.duration || 0,
                    buffered: e ? e.getBuffered() : [],
                    volume: this.volume,
                    muted: this.muted,
                    rate: this.rate,
                    backend: this.backend?.type || null,
                    error: this.error,
                    report: this.report,
                    plan: this.plan,
                    info: this.info,
                    file: this.file,
                    wantPlay: this.wantPlay,
                    slow: this.slow,
                    autoplayBlocked: this.autoplayBlocked,
                    seekTarget: this.seekTarget,
                    notice: this.notice,
                    warnings: this.warnings,
                    availableBackends: this.report ? Aa.available(this.report) : [],
                    source: this.source,
                    sessionId: this.session.id
                }
            }
            notify() {
                this.destroyed && this.machine.state !== "destroyed" || (this.snap = this.buildSnapshot(), this.listeners.forEach(e => e()))
            }
            dispatch(e) {
                this.machine.ctx.wantPlay = this.wantPlay, this.machine.dispatch(e)
            }
            attach(e) {
                this.container = e
            }
            async open(e, a = {}) {
                if (this.destroyed) return;
                let newSrc = e !== this.source;
                if (!this.container) throw new k("no-container", "\u64AD\u653E\u5668\u5BB9\u5668\u672A\u5C31\u7EEA");
                this.teardown(!1);
                let n = new tl;
                this.session = n, this.ok = n.guard();
                let i = this.ok;
                this.diag = new Pi(n.id), this.diag.markOpen(), this.source = e, this.error = null, this.report = null, this.plan = null, this.info = null, this.file = null, this.notice = "", this.warnings = [], this.autoplayBlocked = !1, this.triedFallback = !1, this.backendReady = !1, this.pendingSeek = null, this.seekTarget = null, this.playingSeen = !1;
                a = {
                    ...a
                }, newSrc && (this.forcedBackend = void 0, this.failures = [], this.triedFallback = !1), a.backend = a.backend || this.forcedBackend || (gpLS("gp_engine") === "mse" ? "mse" : "webcodecs");
                let l = a.startTime || 0;
                this.lastTime = l, this.wantPlay = a.autoplay !== !1, this.dispatch("OPEN");
                let u = new ju({
                        sessionId: n.id,
                        fetchImpl: this.opts.fetchImpl,
                        trace: this.diag.trace,
                        ...this.opts.loaderOptions
                    }),
                    s = new Nu(u);
                this.loader = u;
                let r = {
                    loader: u,
                    demuxer: s,
                    plan: {
                        backend: null,
                        mode: "unsupported",
                        reasons: [],
                        alternatives: []
                    },
                    report: null,
                    events: this.makeEvents(i),
                    session: n,
                    diagnostics: this.diag,
                    memoryGB: (this.opts.env || Uu()).memoryGB
                };
                this.deps = r, this.seekMgr = new $i({
                    session: n,
                    doSeek: (h, c) => this.doSeek(h, c),
                    cancelObsolete: h => u.cancelObsolete(h),
                    onSeekStart: (h, c) => {
                        this.seekTarget = h, this.diag.seekStart(c), this.backendReady && this.dispatch("SEEK_START"), this.notify()
                    },
                    onSeekDone: (h, c) => {
                        this.diag.seekDone(c), this.seekTarget = null, this.lastTime = h, this.dispatch("SEEK_DONE"), this.notify()
                    },
                    onSeekFailed: (h, c) => {
                        this.seekTarget = null, this.recoverFromSeekFailure(h, c)
                    }
                }, this.opts.seekIntervalMs ?? 120), this.startPoll(), this.dispatch("LOAD_METADATA");
                let o = this.opts.env || Uu(),
                    d = null;
                if (o.mediaSource && a.backend === "mse") try {
                    d = this.factory("mse", r), d.prepare(this.container), this.backend = d, this.diag.metrics.backend = "mse", this.wantPlay && this.issuePlay(d, i)
                } catch (h) {
                    d = null, this.backend = null, this.warnings.push("MSE \u5916\u58F3\u521B\u5EFA\u5931\u8D25\uFF1A" + String(h?.message || h))
                }
                this.notify();
                try {
                    if (this.file = await u.open(e), !i()) return;
                    this.info = await s.init().catch(async x => {
                        s = await gpStreamOpen(x, u, n, o);
                        if (!i()) throw x;
                        return s.init()
                    });
                    if (!i()) return;
                    if (s.stream) {
                        r.demuxer = s;
                        await this.dropBackend()
                    }
                    this.warnings = [...this.warnings, ...s.warnings], this.diag.once("metadataMs");
                    let h = await sp(this.info, s.stream ? s.env(o) : o);
                    if (!i()) return;
                    this.report = h, r.report = h, this.diag.metrics.codec = [h.video?.track.codec.codec, h.audio?.track.codec.codec].filter(Boolean).join(" + ");
                    let c = h.plan;
                    if (a.backend && a.backend !== c.backend && (c = Aa.planFor(h, a.backend) || c), this.plan = c, r.plan = c, this.notice = c.mode === "audio-only" ? "\u89C6\u9891\u7F16\u7801\u4E0D\u53D7\u652F\u6301\uFF0C\u4EC5\u64AD\u653E\u97F3\u9891" : c.mode === "video-only" ? "\u97F3\u9891\u7F16\u7801\u4E0D\u53D7\u652F\u6301\uFF0C\u4EC5\u64AD\u653E\u753B\u9762" : "", !c.backend) {
                        await this.dropBackend(), this.error = new k("codec-unsupported", c.reasons.join(`
`) || "\u5F53\u524D\u6D4F\u89C8\u5668\u65E0\u6CD5\u64AD\u653E\u6B64\u6587\u4EF6\u7684\u7F16\u7801", !1), this.dispatch("UNSUPPORTED"), this.notify();
                        return
                    }
                    if (this.dispatch("METADATA_READY"), !i()) return;
                    if (!this.backend || this.backend.type !== c.backend) {
                        await this.dropBackend();
                        let p = this.factory(c.backend, r);
                        p.prepare(this.container), this.backend = p, this.diag.metrics.backend = c.backend, this.wantPlay && c.backend === "mse" && this.issuePlay(p, i)
                    }
                    this.notify(), await this.initBackend(this.backend, this.pendingSeek ?? l, i)
                } catch (h) {
                    if (!i() || Ea(h)) return;
                    await this.handleFatal(this.toPlayerError(h), l)
                }
            }
            async initBackend(e, a, n) {
                if (await e.init(a), !(!n() || this.backend !== e)) {
                    if (this.backendReady = !0, this.diag.once("initMs"), this.settlePlaying(), e.setVolume(this.volume), e.setMuted(this.muted), e.setPlaybackRate(this.rate), this.pendingSeek !== null) {
                        let i = this.pendingSeek;
                        this.pendingSeek = null, this.seek(i)
                    }
                    this.wantPlay && e.type === "webcodecs" && this.issuePlay(e, n), this.notify()
                }
            }
            settlePlaying() {
                this.playingSeen && this.wantPlay && this.machine.state === "ready" && this.dispatch("PLAY_STARTED")
            }
            issuePlay(e, a) {
                e.play().then(() => {
                    a() && this.notify()
                }, n => {
                    if (!a()) return;
                    let i = n?.name;
                    if (!(i === "AbortError" || Ea(n))) {
                        if (i === "NotAllowedError") {
                            this.autoplayBlocked = !0, this.wantPlay = !1, this.diag.metrics.playRejected = "NotAllowedError", this.dispatch("PAUSE"), this.notify();
                            return
                        }
                        if (i === "NotSupportedError") {
                            this.handleFatal(new k("codec-unsupported", "\u6D4F\u89C8\u5668\u62D2\u7EDD\u64AD\u653E\u6B64\u5A92\u4F53\uFF1A" + n.message, !1, n), this.lastTime);
                            return
                        }
                        this.diag.metrics.playRejected = String(i || n)
                    }
                })
            }
            makeEvents(e) {
                return {
                    onMetadata: () => {},
                    onFirstFrame: () => {
                        e() && (this.diag.once("firstFrameMs"), this.dispatch("FIRST_FRAME"), this.settlePlaying())
                    },
                    onPlaying: () => {
                        e() && (this.diag.once("clickToPlayMs"), this.diag.bufferingEnd(), this.wantPlay = !0, this.autoplayBlocked = !1, this.playingSeen = !0, this.dispatch("PLAY_STARTED"))
                    },
                    onWaiting: () => {
                        e() && (this.machine.state === "playing" && this.dispatch("WAITING"), this.notify())
                    },
                    onPaused: () => {
                        e() && (this.playingSeen = !1, (this.machine.state === "playing" || this.machine.state === "buffering") && (this.wantPlay = !1, this.dispatch("PAUSE")))
                    },
                    onEnded: () => {
                        e() && (this.playingSeen = !1, this.wantPlay = !1, this.dispatch("ENDED"))
                    },
                    onSeeked: () => {},
                    onWarn: a => {
                        e() && (this.warnings = [...this.warnings, a], this.notify())
                    },
                    onAudioFailed: a => {
                        if (!e() || !this.report || this.triedFallback || !this.backend || this.backend.type !== "webcodecs") return;
                        let n = Aa.planFor(this.report, "mse");
                        n && n.mode === "full" && this.handleFatal(new k("audio-failed", "WebCodecs 音频解码失败（" + (a?.message || a) + "），视频可以解码，改用 MSE 以获得声音", !1), this.safeTime())
                    },
                    onError: (a, n) => {
                        e() && (n ? this.handleFatal(a, this.safeTime()) : (this.slow = !0, this.diag.metrics.recoveries++, this.notify()))
                    }
                }
            }
            toPlayerError(e) {
                if (e instanceof k) return e;
                if (e && (e.name === "QuotaExceededError" || e.name === "InvalidStateError")) return new k("sourcebuffer-error", "MSE \u521D\u59CB\u5316\u5931\u8D25\uFF1A" + String(e.message || e.name), !1, e);
                let a = e?.kind,
                    n = String(e?.message || e);
                if (a) {
                    let i = {
                        http2: "\u7F51\u7EDC\u4F20\u8F93\u9519\u8BEF\uFF08HTTP/2 \u534F\u8BAE\u9519\u8BEF\uFF09\uFF0C\u5DF2\u81EA\u52A8\u91CD\u8BD5\u4ECD\u5931\u8D25",
                        network: "\u7F51\u7EDC\u9519\u8BEF",
                        timeout: "\u8BF7\u6C42\u8D85\u65F6",
                        http: n,
                        "range-mismatch": "\u670D\u52A1\u5668\u8FD4\u56DE\u7684 Range \u4E0E\u8BF7\u6C42\u4E0D\u7B26",
                        "length-mismatch": "\u670D\u52A1\u5668\u8FD4\u56DE\u7684\u6570\u636E\u957F\u5EA6\u4E0D\u7B26",
                        "range-ignored": "\u670D\u52A1\u5668\u4E0D\u652F\u6301 Range\uFF0C\u65E0\u6CD5\u6D41\u5F0F\u64AD\u653E",
                        "range-not-satisfiable": "\u8BF7\u6C42\u7684\u8303\u56F4\u8D85\u51FA\u6587\u4EF6\u5927\u5C0F"
                    };
                    return new k("network-" + a, i[a] || n, e.retriable !== !1, e)
                }
                return new k("unknown", n, !0, e)
            }
            safeTime() {
                try {
                    return this.backend?.getCurrentTime() ?? this.lastTime
                } catch {
                    return this.lastTime
                }
            }
            async dropBackend() {
                let e = this.backend;
                if (this.backend = null, this.backendReady = !1, e) try {
                    await e.destroy()
                } catch {}
            }
            async handleFatal(e, a) {
                if (!this.session.active || this.destroyed) return;
                this.failures = this.failures || [];
                this.backend && this.failures.push({
                    backend: this.backend.type,
                    code: e.code,
                    message: e.message
                });
                let FB = ["codec-unsupported", "decode-error", "media-error", "sourcebuffer-error", "append-failed", "unknown", "decode-stall", "no-playable-track", "audio-failed", "video-not-rendered", "backend-unavailable"];
                if (FB.includes(e.code) && this.report && this.backend && !this.triedFallback) {
                    let l = Aa.fallbackFor(this.report, this.backend.type);
                    if (l) {
                        this.triedFallback = !0, this.forcedBackend = l, this.warnings.push(`${this.backend.type === "mse" ? "MSE" : "WebCodecs"} 后端失败（${e.message}），已自动回退到 ${l === "mse" ? "MSE" : "WebCodecs"} 并从当前位置继续播放`);
                        try {
                            await this.switchBackend(l, a);
                            return
                        } catch (u) {
                            e = this.toPlayerError(u), this.failures.push({
                                backend: l,
                                code: e.code,
                                message: e.message
                            })
                        }
                    }
                }
                if (this.failures.length > 1) {
                    let n = this.failures.map(u => `${u.backend === "mse" ? "MSE" : "WebCodecs"}：${u.message}`).join("\n");
                    e = new k(e.code, n, e.retriable, e.detail)
                }
                this.error = e, this.diag.mark("error:" + e.code);
                let i = e.code.startsWith("network") || e.code === "data-timeout" || e.code === "seek-timeout" || e.code.startsWith("timeout");
                this.lastTime = a, this.seekMgr?.destroy(), await this.dropBackend(), this.dispatch(e.code === "codec-unsupported" ? "UNSUPPORTED" : i ? "NETWORK_ERROR" : "DECODE_ERROR"), this.notify()
            }
            async recoverFromSeekFailure(e, a) {
                if (!this.session.active) return;
                let n = this.toPlayerError(e);
                if (n.retriable && this.recoveries < 2 && this.source) {
                    this.recoveries++, this.diag.metrics.recoveries++;
                    let i = this.source,
                        l = this.wantPlay;
                    await this.open(i, {
                        autoplay: l,
                        startTime: a
                    });
                    return
                }
                await this.handleFatal(n, a)
            }
            async play() {
                if (this.destroyed) return;
                let e = this.machine.state;
                if (e === "error" || e === "unsupported") return this.retry();
                this.wantPlay = !0, this.autoplayBlocked = !1, this.diag.once("clickToPlayMs"), this.backend && this.issuePlay(this.backend, this.ok), this.notify()
            }
            pause() {
                this.destroyed || (this.wantPlay = !1, this.backend?.pause(), (this.machine.state === "playing" || this.machine.state === "buffering") && this.dispatch("PAUSE"), this.notify())
            }
            async togglePlay() {
                let e = this.machine.state;
                e === "playing" || e === "buffering" && this.wantPlay ? this.pause() : await this.play()
            }
            seek(e) {
                if (this.destroyed || !this.seekMgr) return Promise.resolve();
                let a = this.info?.duration || 1 / 0,
                    n = ec(e, 0, Math.max(0, a - .001));
                return this.seekTarget = n, this.lastTime = n, this.backendReady ? (this.notify(), this.seekMgr.request(n)) : (this.pendingSeek = n, this.notify(), Promise.resolve())
            }
            async doSeek(e, a) {
                !this.backend || !this.backendReady || await this.backend.seek(e, a)
            }
            setVolume(e) {
                this.volume = ec(e, 0, 1), this.volume > 0 && this.muted && (this.muted = !1), this.backend?.setVolume(this.volume), this.backend?.setMuted(this.muted), this.persist(), this.notify()
            }
            setMuted(e) {
                this.muted = e, this.backend?.setMuted(e), this.persist(), this.notify()
            }
            setPlaybackRate(e) {
                this.rate = e, this.backend?.setPlaybackRate(e), this.notify()
            }
            persist() {
                let e = this.opts.storage === void 0 ? Sp() : this.opts.storage;
                try {
                    e?.setItem("gp_pv_vol", String(this.volume)), e?.setItem("gp_pv_muted", this.muted ? "1" : "0")
                } catch {}
            }
            async switchBackend(e, a) {
                if (this.destroyed || !this.report || !this.deps || !this.container) return;
                let n = Aa.planFor(this.report, e);
                if (!n) throw new k("backend-unavailable", `${e.toUpperCase()} \u540E\u7AEF\u65E0\u6CD5\u64AD\u653E\u6B64\u6587\u4EF6`, !1);
                if (this.backend?.type === e && this.backendReady) return;
                let i = a ?? this.safeTime(),
                    l = this.wantPlay || this.machine.state === "playing" || this.machine.state === "buffering";
                this.session.bumpRequest(), this.ok = this.session.guard();
                let u = this.ok;
                this.deps.events = this.makeEvents(u), this.diag.metrics.backendSwitches++, this.seekMgr?.destroy(), this.dispatch("SWITCH_BACKEND"), this.lastTime = i, this.notify(), await this.dropBackend(), this.plan = n, this.deps.plan = n, this.notice = n.mode === "full" && e === "webcodecs" ? "\u4F7F\u7528 WebCodecs \u540E\u7AEF\u64AD\u653E" : "";
                let s = this.deps;
                this.seekMgr = new $i({
                    session: this.session,
                    doSeek: (o, d) => this.doSeek(o, d),
                    cancelObsolete: o => this.loader?.cancelObsolete(o),
                    onSeekStart: (o, d) => {
                        this.seekTarget = o, this.diag.seekStart(d), this.dispatch("SEEK_START"), this.notify()
                    },
                    onSeekDone: (o, d) => {
                        this.diag.seekDone(d), this.seekTarget = null, this.lastTime = o, this.dispatch("SEEK_DONE"), this.notify()
                    },
                    onSeekFailed: (o, d) => {
                        this.seekTarget = null, this.recoverFromSeekFailure(o, d)
                    }
                }, this.opts.seekIntervalMs ?? 120);
                let r = this.factory(e, s);
                r.prepare(this.container), this.backend = r, this.diag.metrics.backend = e, this.wantPlay = l, this.playingSeen = !1, this.dispatch("SWITCH_DONE");
                try {
                    l && e === "mse" && this.issuePlay(r, u), await this.initBackend(r, i, u)
                } catch (o) {
                    if (!u() || Ea(o)) return;
                    throw this.toPlayerError(o)
                }
            }
            async retry() {
                if (!this.source || this.destroyed) return;
                this.recoveries = 0, this.forcedBackend = void 0, this.triedFallback = !1, this.failures = [];
                let e = this.source;
                this.dispatch("RETRY"), await this.open(e, {
                    autoplay: !0,
                    startTime: this.lastTime
                })
            }
            /* 定期清除“已经播放过”的内容缓存：按播放位置换算出各轨道的字节偏移，丢弃之前的数据块（保留文件头与最近 15 秒，便于小范围回看） */
            gpEvictPlayed() {
                try {
                    let dm = this.deps && this.deps.demuxer,
                        ld = this.loader && this.loader.rm,
                        be = this.backend;
                    if (!ld || !be || !this.backendReady || !(ld.total > 0)) return;
                    let t = be.getCurrentTime() - 15;
                    if (!(t > 0) || !dm || !(dm.moov || dm.stream)) return;
                    let keep = dm.stream ? dm.evictOffset(t) : 1 / 0;
                    for (let tr of dm.stream ? [] : dm.moov.tracks) {
                        let k = tr.info && tr.info.kind;
                        if (k !== "video" && k !== "audio" || !tr.index || !tr.index.count) continue;
                        let i = tr.index.indexAtTime(t, tr.time);
                        i >= 0 && (keep = Math.min(keep, tr.index.off[i]))
                    }
                    if (!isFinite(keep)) return;
                    let freed = ld.o.store.evictBlocks(`${Zv}|${ld.o.fileKey}|${ld.total}|`, Math.floor(keep / ld.blockSize));
                    this.gpEvicted = (this.gpEvicted || 0) + freed
                } catch {}
            }
            startPoll() {
                this.poll && clearInterval(this.poll);
                let e = {
                    metadata: 3e4,
                    firstFrame: 3e4,
                    buffering: 25e3,
                    seeking: 25e3,
                    slow: 6e3,
                    ...this.opts.timeouts
                };
                this.poll = setInterval(() => {
                    if (this.destroyed) return;
                    Date.now() - (this.gpEvictAt || 0) > 5e3 && (this.gpEvictAt = Date.now(), this.gpEvictPlayed());
                    let a = this.machine.state,
                        n = Date.now() - this.stateSince,
                        i = a === "initializing" || a === "loading-metadata" || a === "loading-first-frame" || a === "buffering" || a === "seeking" || a === "switching-backend",
                        l = a === "initializing" || a === "loading-metadata" ? e.metadata : a === "loading-first-frame" || a === "switching-backend" ? e.firstFrame : a === "buffering" ? e.buffering : e.seeking;
                    if (i && !(a === "buffering" && !this.wantPlay)) {
                        if (n > l) {
                            this.handleFatal(new k(a === "buffering" ? "buffer-timeout" : a === "seeking" ? "seek-timeout" : a === "loading-first-frame" ? "first-frame-timeout" : "metadata-timeout", a === "buffering" ? "\u7F13\u51B2\u8D85\u65F6\uFF1A\u7F51\u7EDC\u592A\u6162\u6216\u8FDE\u63A5\u4E2D\u65AD" : a === "seeking" ? "\u8DF3\u8F6C\u8D85\u65F6" : a === "loading-first-frame" ? "\u9996\u5E27\u8D85\u65F6\uFF1A\u6570\u636E\u672A\u80FD\u53CA\u65F6\u5230\u8FBE" : "\u8BFB\u53D6\u5A92\u4F53\u4FE1\u606F\u8D85\u65F6", !0), this.safeTime());
                            return
                        }
                        n > e.slow && !this.slow && (this.slow = !0)
                    }
                    this.machine.state === "playing" && (this.lastTime = this.safeTime()), this.notify()
                }, this.opts.pollMs ?? 250)
            }
            async teardown(e) {
                this.poll && (clearInterval(this.poll), this.poll = null), this.seekMgr?.destroy(), this.seekMgr = null, this.session.invalidate();
                let a = this.loader,
                    n = this.backend;
                if (this.loader = null, this.backend = null, this.backendReady = !1, this.deps = null, n) try {
                    await n.destroy()
                } catch {}
                if (a) try {
                    await a.destroy()
                } catch {}
            }
            async destroy() {
                this.destroyed || (this.destroyed = !0, this.dispatch("CLOSE"), await this.teardown(!0), this.listeners.clear())
            }
        };

    function Sp() {
        try {
            return typeof localStorage < "u" ? localStorage : null
        } catch {
            return null
        }
    }
    var ac = ft(zt(), 1),
        kp = {
            play: "M7 5.6c0-1.3 1.4-2 2.5-1.4l9.4 6.1c1 .6 1 2.1 0 2.8l-9.4 6.1c-1.1.7-2.5-.1-2.5-1.4z",
            pause: "M6 6a2 2 0 0 1 4 0v12a2 2 0 0 1-4 0zM14 6a2 2 0 0 1 4 0v12a2 2 0 0 1-4 0z",
            vol: "M11 5.2 7 8.5H4.5A1.5 1.5 0 0 0 3 10v4a1.5 1.5 0 0 0 1.500 1.500H7l4 3.3c.8.7 2 .1 2-1V6.2c0-1.100-1.200-1.700-2-1zM15.500 8.200a1 1 0 0 1 1.400.1 5.600 5.600 0 0 1 0 7.400 1 1 0 1 1-1.500-1.300 3.600 3.600 0 0 0 0-4.800 1 1 0 0 1 .1-1.400z",
            vol0: "M11 5.2 7 8.5H4.5A1.5 1.5 0 0 0 3 10v4a1.5 1.5 0 0 0 1.500 1.500H7l4 3.3c.8.7 2 .1 2-1V6.2c0-1.100-1.200-1.700-2-1zM15.300 9.300a1 1 0 0 1 1.400 0l1.300 1.300 1.300-1.300a1 1 0 0 1 1.400 1.400L19.400 12l1.300 1.300a1 1 0 0 1-1.400 1.400L18 13.400l-1.300 1.300a1 1 0 0 1-1.400-1.400l1.300-1.300-1.300-1.300a1 1 0 0 1 0-1.400z",
            full: "M4 9V6a2 2 0 0 1 2-2h3v2H6v3zm11-5h3a2 2 0 0 1 2 2v3h-2V6h-3zM4 15h2v3h3v2H6a2 2 0 0 1-2-2zm14 0h2v3a2 2 0 0 1-2 2h-3v-2h3z",
            exit: "M9 4v3a2 2 0 0 1-2 2H4V7h3V4zm6 0h2v3h3v2h-3a2 2 0 0 1-2-2zM4 15h3a2 2 0 0 1 2 2v3H7v-3H4zm13 0h3v2h-3v3h-2v-3a2 2 0 0 1 2-2z",
            x: "M6.400 5 12 10.600 17.600 5 19 6.400 13.400 12l5.600 5.600-1.400 1.400L12 13.400 6.400 19 5 17.600 10.600 12 5 6.400z",
            info: "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16zm0 7a1 1 0 0 1 1 1v4a1 1 0 0 1-2 0v-4a1 1 0 0 1 1-1zm0-4a1.3 1.3 0 1 1 0 2.600 1.3 1.3 0 0 1 0-2.600z",
            retry: "M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z",
            warn: "M10.300 3.500a2 2 0 0 1 3.400 0l8 13.800A2 2 0 0 1 20 20H4a2 2 0 0 1-1.700-2.700zM11 9v5h2V9zm0 6.500v2h2v-2z",
            gear: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
            download: "M11 4a1 1 0 0 1 2 0v8.600l2.800-2.800 1.400 1.400L12 16.400l-5.200-5.200 1.400-1.400 2.800 2.800zM5 18h14a1 1 0 0 1 0 2H5a1 1 0 0 1 0-2z"
        };

    function xe({
        name: t
    }) {
        if (t === "back10" || t === "fwd10") return (0, ac.jsx)("svg", {
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 1.8,
            strokeLinecap: "round",
            strokeLinejoin: "round",
            "aria-hidden": "true",
            children: (0, ac.jsx)("path", {
                d: t === "back10" ? "M4.5 9a8 8 0 1 1-.4 5M4 4.5V9h4.5M9.3 10.8v5M12.4 12v2.6a1.3 1.3 0 0 0 2.6 0V12a1.3 1.3 0 0 0-2.6 0z" : "M19.5 9a8 8 0 1 0 .4 5M20 4.5V9h-4.5M9.3 10.8v5M12.4 12v2.6a1.3 1.3 0 0 0 2.6 0V12a1.3 1.3 0 0 0-2.6 0z"
            })
        });
        if (t === "gear") return (0, ac.jsx)("svg", {
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 1.8,
            strokeLinecap: "round",
            strokeLinejoin: "round",
            "aria-hidden": "true",
            children: (0, ac.jsx)("path", {
                d: kp.gear
            })
        });
        return (0, ac.jsx)("svg", {
            viewBox: "0 0 24 24",
            fill: "currentColor",
            "aria-hidden": "true",
            children: (0, ac.jsx)("path", {
                d: kp[t] || kp.info
            })
        })
    }
    var Fa = ft(tn(), 1),
        xa = ft(zt(), 1),
        Kn = t => {
            (!isFinite(t) || t < 0) && (t = 0);
            let e = Math.floor(t / 3600),
                a = Math.floor(t % 3600 / 60),
                n = Math.floor(t % 60);
            return (e ? e + ":" + String(a).padStart(2, "0") : String(a)) + ":" + String(n).padStart(2, "0")
        };

    function Ap({
        currentTime: t,
        duration: e,
        buffered: a,
        seekTarget: n,
        disabled: i,
        onPreview: l,
        onCommit: u
    }) {
        let s = (0, Fa.useRef)(null),
            [r, o] = (0, Fa.useState)(null),
            [d, h] = (0, Fa.useState)(null),
            c = (0, Fa.useCallback)(g => {
                let E = s.current.getBoundingClientRect();
                return Math.max(0, Math.min(1, (g - E.left) / Math.max(1, E.width))) * e
            }, [e]),
            p = r ?? n ?? t,
            b = e > 0 ? Math.min(100, p / e * 100) : 0;
        return (0, xa.jsx)("div", {
            ref: s,
            className: "gpp-tl" + (r !== null ? " drag" : ""),
            role: "slider",
            "aria-label": "\u64AD\u653E\u8FDB\u5EA6",
            "aria-valuemin": 0,
            "aria-valuemax": Math.round(e),
            "aria-valuenow": Math.round(p),
            onPointerDown: g => {
                if (i || !e) return;
                g.stopPropagation(), g.currentTarget.setPointerCapture(g.pointerId);
                let E = c(g.clientX);
                o(E), l?.(E)
            },
            onPointerMove: g => {
                if (!e) return;
                let E = c(g.clientX);
                h(E), r !== null && (o(E), l?.(E))
            },
            onPointerUp: g => {
                if (r === null) return;
                let E = c(g.clientX);
                o(null), l?.(null), u(E)
            },
            onPointerCancel: () => {
                o(null), l?.(null)
            },
            onPointerLeave: () => h(null),
            onClick: g => g.stopPropagation(),
            children: (0, xa.jsxs)("div", {
                className: "bar",
                children: [e > 0 && a.map((g, E) => (0, xa.jsx)("div", {
                    className: "buf",
                    style: {
                        left: g.start / e * 100 + "%",
                        width: Math.max(0, (g.end - g.start) / e * 100) + "%"
                    }
                }, E)), (0, xa.jsx)("div", {
                    className: "pos",
                    style: {
                        width: b + "%"
                    }
                }), (0, xa.jsx)("div", {
                    className: "knob",
                    style: {
                        left: b + "%"
                    }
                }), (d !== null || r !== null) && e > 0 && (0, xa.jsx)("div", {
                    className: "hint",
                    style: {
                        left: (r ?? d) / e * 100 + "%"
                    },
                    children: Kn(r ?? d)
                })]
            })
        })
    }
    var wa = ft(zt(), 1);

    function xp({
        snap: t,
        onPlay: e
    }) {
        let a = t.state,
            n = "";
        switch (a) {
            case "initializing":
                n = "\u6B63\u5728\u521D\u59CB\u5316\u64AD\u653E\u5668\u2026";
                break;
            case "loading-metadata":
                n = "\u6B63\u5728\u8BFB\u53D6\u5A92\u4F53\u4FE1\u606F\u2026";
                break;
            case "loading-first-frame":
                n = t.plan?.mode === "audio-only" ? "\u6B63\u5728\u52A0\u8F7D\u97F3\u9891\u2026" : "\u6B63\u5728\u52A0\u8F7D\u9996\u5E27\u2026";
                break;
            case "buffering":
                n = "\u7F13\u51B2\u4E2D\u2026";
                break;
            case "seeking":
                n = `\u6B63\u5728\u8DF3\u8F6C\u5230 ${Kn(t.seekTarget??t.currentTime)}\u2026`;
                break;
            case "switching-backend":
                n = "\u6B63\u5728\u5207\u6362\u64AD\u653E\u5F15\u64CE\u2026";
                break
        }
        let i = !!n,
            l = !i && (a === "ready" || a === "paused") && (t.autoplayBlocked || a === "ready" && !t.wantPlay || a === "paused" && !t.wantPlay);
        return (0, wa.jsxs)("div", {
            className: "gpp-center",
            children: [i && (0, wa.jsx)("div", {
                className: "gpp-spin",
                role: "status",
                "aria-label": n
            }), i && (0, wa.jsxs)("div", {
                className: "gpp-status" + (t.slow ? " slow" : ""),
                children: [n, t.slow ? "\uFF08\u6BD4\u5E73\u65F6\u6162\uFF0C\u8BF7\u7A0D\u5019\uFF09" : ""]
            }), l && (0, wa.jsx)("button", {
                className: "gpp-bigplay",
                "aria-label": "\u64AD\u653E",
                onClick: u => {
                    u.stopPropagation(), e()
                },
                children: (0, wa.jsx)(xe, {
                    name: "play"
                })
            }), t.autoplayBlocked && !i && (0, wa.jsx)("div", {
                className: "gpp-tip",
                children: "\u6D4F\u89C8\u5668\u963B\u6B62\u4E86\u81EA\u52A8\u64AD\u653E\uFF0C\u8BF7\u70B9\u51FB\u64AD\u653E"
            })]
        })
    }
    var Z = ft(zt(), 1),
        wp = t => t === null ? (0, Z.jsx)("span", {
            className: "gpp-na",
            children: "\u2014"
        }) : t ? (0, Z.jsx)("span", {
            className: "gpp-ok",
            children: "\u2713 \u652F\u6301"
        }) : (0, Z.jsx)("span", {
            className: "gpp-no",
            children: "\u2717 \u4E0D\u652F\u6301"
        });

    function zp({
        s: t,
        kind: e
    }) {
        let a = t.track.codec;
        return (0, Z.jsxs)("tr", {
            children: [(0, Z.jsx)("th", {
                children: e
            }), (0, Z.jsxs)("td", {
                children: [t.label, (0, Z.jsxs)("div", {
                    className: "gpp-na",
                    children: [a.codec, a.fourcc && a.fourcc !== a.codec.split(".")[0] ? ` \xB7 ${a.fourcc}` : ""]
                }), t.track.kind === "video" && (0, Z.jsxs)("div", {
                    className: "gpp-na",
                    children: [t.track.width, "\xD7", t.track.height, a.bitDepth ? ` \xB7 ${a.bitDepth}-bit` : "", a.chroma ? ` \xB7 ${a.chroma}` : "", a.hdr ? ` \xB7 ${a.hdr}` : ""]
                }), t.track.kind === "audio" && (0, Z.jsxs)("div", {
                    className: "gpp-na",
                    children: [t.track.sampleRate, " Hz \xB7 ", t.track.channels, " ch"]
                }), t.notes.map((n, i) => (0, Z.jsx)("div", {
                    className: "gpp-no",
                    children: n
                }, i))]
            }), (0, Z.jsx)("td", {
                children: wp(t.mse)
            }), (0, Z.jsx)("td", {
                children: wp(t.webcodecs)
            })]
        })
    }

    function is({
        report: t,
        info: e
    }) {
        return t ? (0, Z.jsxs)("div", {
            children: [(0, Z.jsxs)("table", {
                className: "gpp-codec",
                children: [(0, Z.jsx)("thead", {
                    children: (0, Z.jsxs)("tr", {
                        children: [(0, Z.jsx)("th", {}), (0, Z.jsx)("th", {
                            children: "\u8F68\u9053"
                        }), (0, Z.jsx)("th", {
                            children: "MSE"
                        }), (0, Z.jsx)("th", {
                            children: "WebCodecs"
                        })]
                    })
                }), (0, Z.jsxs)("tbody", {
                    children: [t.video && (0, Z.jsx)(zp, {
                        s: t.video,
                        kind: "\u89C6\u9891"
                    }), t.audioCandidates.map(a => (0, Z.jsx)(zp, {
                        s: a,
                        kind: "\u97F3\u9891"
                    }, a.track.id))]
                })]
            }), e && (0, Z.jsxs)("div", {
                className: "gpp-na",
                style: {
                    marginTop: 6
                },
                children: e.container ? e.container + " \u5BB9\u5668 \xB7 \u5728\u6D4F\u89C8\u5668\u5185\u5B9E\u65F6\u91CD\u5C01\u88C5\u64AD\u653E\uFF08\u4E0D\u8F6C\u7801\uFF09" : [e.brands.slice(0, 4).join(" / "), " \xB7 moov \u4F4D\u4E8E\u6587\u4EF6", e.moovAtEnd ? "\u5C3E\u90E8" : "\u5934\u90E8", "\uFF08", (e.moovSize / 1024).toFixed(0), " KB\uFF09", e.moovAtEnd && e.fileSize > 50 * 1048576 ? " \xB7 \u5EFA\u8BAE ffmpeg -c copy -movflags +faststart \u91CD\u6392\u4EE5\u52A0\u5FEB\u8D77\u64AD" : ""]
            }), (0, Z.jsxs)("div", {
                className: "gpp-na",
                style: {
                    marginTop: 4
                },
                children: ["\u73AF\u5883\uFF1AMSE ", t.env.mse ? "\u6709" : "\u65E0", " \xB7 VideoDecoder ", t.env.videoDecoder ? "\u6709" : "\u65E0", " \xB7 AudioDecoder ", t.env.audioDecoder ? "\u6709" : "\u65E0", " \xB7 MediaCapabilities ", t.env.mediaCapabilities ? "\u6709" : "\u65E0"]
            })]
        }) : (0, Z.jsx)("div", {
            className: "gpp-na",
            children: "\u7F16\u7801\u4FE1\u606F\u5C1A\u672A\u5C31\u7EEA"
        })
    }
    var Bt = ft(zt(), 1),
        ag = {
            "codec-unsupported": "\u65E0\u6CD5\u89E3\u7801\u6B64\u89C6\u9891\u7684\u7F16\u7801",
            "decode-error": "\u89E3\u7801\u51FA\u9519",
            "media-error": "\u5A92\u4F53\u64AD\u653E\u51FA\u9519",
            "container-unsupported": "\u4E0D\u652F\u6301\u7684\u6587\u4EF6\u683C\u5F0F",
            "not-mp4": "\u4E0D\u662F\u6709\u6548\u7684 MP4 \u6587\u4EF6",
            "no-moov": "\u6587\u4EF6\u4E0D\u5B8C\u6574",
            "moov-too-large": "\u5A92\u4F53\u4FE1\u606F\u8FC7\u5927",
            "fragmented-mp4": "\u6682\u4E0D\u652F\u6301\u5206\u7247 MP4",
            "buffer-timeout": "\u7F13\u51B2\u8D85\u65F6",
            "seek-timeout": "\u8DF3\u8F6C\u8D85\u65F6",
            "metadata-timeout": "\u8BFB\u53D6\u5A92\u4F53\u4FE1\u606F\u8D85\u65F6",
            "first-frame-timeout": "\u9996\u5E27\u52A0\u8F7D\u8D85\u65F6",
            "data-timeout": "\u6570\u636E\u52A0\u8F7D\u8D85\u65F6"
        };

    function Cp({
        snap: t,
        onRetry: e,
        onClose: a,
        downloadUrl: n,
        onSwitch: i
    }) {
        let l = t.error,
            u = t.state === "unsupported",
            s = l && ag[l.code] || (l?.code.startsWith("network") ? "\u7F51\u7EDC\u9519\u8BEF" : u ? "\u65E0\u6CD5\u64AD\u653E\u6B64\u6587\u4EF6" : "\u64AD\u653E\u51FA\u9519"),
            r = t.report ? ["mse", "webcodecs"].filter(o => t.availableBackends.includes(o) && o !== t.backend) : [];
        return (0, Bt.jsx)("div", {
            className: "gpp-err",
            onClick: o => o.stopPropagation(),
            onDoubleClick: o => o.stopPropagation(),
            children: (0, Bt.jsxs)("div", {
                className: "box",
                role: "alert",
                children: [(0, Bt.jsxs)("h3", {
                    children: [(0, Bt.jsx)("span", {
                        className: u ? "gpp-na" : "gpp-no",
                        children: (0, Bt.jsx)(xe, {
                            name: "warn"
                        })
                    }), s]
                }), (0, Bt.jsx)("p", {
                    children: l?.message || "\u672A\u77E5\u9519\u8BEF"
                }), l && (0, Bt.jsxs)("div", {
                    className: "gpp-na",
                    style: {
                        fontSize: 11
                    },
                    children: ["\u9519\u8BEF\u7801\uFF1A", l.code, " \xB7 \u4F1A\u8BDD ", t.sessionId]
                }), t.report && (0, Bt.jsx)(is, {
                    report: t.report,
                    info: t.info
                }), (0, Bt.jsxs)("div", {
                    className: "acts",
                    children: [(!u || !t.report) && l?.retriable !== !1 && (0, Bt.jsx)("button", {
                        className: "gpp-act pri",
                        onClick: e,
                        children: "\u91CD\u8BD5"
                    }),  n && (0, Bt.jsx)("a", {
                        className: "gpp-act",
                        href: n,
                        download: !0,
                        children: "\u4E0B\u8F7D\u539F\u6587\u4EF6"
                    }), a && (0, Bt.jsx)("button", {
                        className: "gpp-act",
                        onClick: a,
                        children: "\u5173\u95ED"
                    })]
                })]
            })
        })
    }
    var Dp = ft(tn(), 1);
    var K = ft(zt(), 1),
        ng = [.5, .75, 1, 1.25, 1.5, 2];

    function gpGroup(label, opts, cur, pick) {
        return (0, K.jsxs)("div", {
            className: "gpp-grp",
            children: [(0, K.jsx)("div", {
                className: "gpp-gl",
                children: label
            }), (0, K.jsx)("div", {
                className: "gpp-gb",
                children: opts.map(o => (0, K.jsx)("button", {
                    type: "button",
                    className: o[0] === cur ? "on" : "",
                    onClick: () => pick(o[0]),
                    children: o[1]
                }, o[0]))
            })]
        }, label)
    }

    function Rp({
        ctrl: t,
        snap: e,
        fullscreen: a,
        onFullscreen: n,
        onClose: i,
        onToggleInfo: l,
        onPreview: u
    }) {
        let [, gpBump] = (0, Dp.useState)(0), gpKeep = () => gpBump(v => v + 1), gpBox = (0, Dp.useRef)(null), [s, r] = (0, Dp.useState)(""), o = e.state === "playing" || e.state === "buffering" && e.wantPlay || e.state === "seeking" && e.wantPlay, d = e.duration > 0 && !["error", "unsupported", "destroyed", "idle"].includes(e.state), h = e.seekTarget ?? e.currentTime;
        /* MKV / TS / 分片 MP4 走实时重封装，只能用 MSE；媒体信息读出之前先按扩展名判断 */
        let gpRemux = e.info ? !!e.info.container : /\.(mkv|mk3d|ts|m2ts|mts)$/i.test(e.source?.name || "");
        (0, Dp.useEffect)(() => {
            if (s !== "set") return;
            let out = ev => { gpBox.current && !gpBox.current.contains(ev.target) && r("") };
            return document.addEventListener("pointerdown", out, !0), () => document.removeEventListener("pointerdown", out, !0)
        }, [s]);
        return (0, K.jsxs)("div", {
            className: "gpp-ctl",
            onClick: c => c.stopPropagation(),
            onDoubleClick: c => c.stopPropagation(),
            children: [(0, K.jsx)(Ap, {
                currentTime: e.currentTime,
                duration: e.duration,
                buffered: e.buffered,
                seekTarget: e.seekTarget,
                disabled: !d,
                onPreview: u,
                onCommit: c => {
                    t.seek(c)
                }
            }), (0, K.jsxs)("div", {
                className: "gpp-row",
                children: [(0, K.jsx)("button", {
                    className: "gpp-btn",
                    "aria-label": o ? "\u6682\u505C" : "\u64AD\u653E",
                    title: o ? "\u6682\u505C (K)" : "\u64AD\u653E (K)",
                    onClick: () => {
                        t.togglePlay()
                    },
                    children: (0, K.jsx)("span", {
                        className: "gpp-ic",
                        children: (0, K.jsx)(xe, {
                            name: o ? "pause" : "play"
                        })
                    }, o ? "pause" : "play")
                }), (0, K.jsx)("button", {
                    className: "gpp-btn gpp-skip",
                    "aria-label": "后退 10 秒",
                    title: "后退 10 秒 (J)",
                    disabled: !d,
                    onClick: () => {
                        t.seek(Math.max(0, h - 10))
                    },
                    children: (0, K.jsx)(xe, {
                        name: "back10"
                    })
                }), (0, K.jsx)("button", {
                    className: "gpp-btn gpp-skip",
                    "aria-label": "前进 10 秒",
                    title: "前进 10 秒 (L)",
                    disabled: !d,
                    onClick: () => {
                        t.seek(Math.min(e.duration, h + 10))
                    },
                    children: (0, K.jsx)(xe, {
                        name: "fwd10"
                    })
                }), (0, K.jsxs)("div", {
                    className: "gpp-vol" + (s === "vol" ? " open" : ""),
                    children: [(0, K.jsx)("button", {
                        className: "gpp-btn",
                        "aria-label": "音量",
                        title: "音量 / 静音 (M)",
                        onClick: () => {
                            window.matchMedia("(hover:none),(max-width:640px)").matches ? r(s === "vol" ? "" : "vol") : t.setMuted(!e.muted)
                        },
                        children: (0, K.jsx)(xe, {
                            name: e.muted || e.volume === 0 ? "vol0" : "vol"
                        })
                    }), (0, K.jsx)("div", {
                        className: "gpp-volpop",
                        children: (0, K.jsx)("input", {
                            type: "range",
                            min: 0,
                            max: 1,
                            step: .02,
                            value: e.muted ? 0 : e.volume,
                            "aria-label": "音量",
                            onChange: c => t.setVolume(+c.target.value)
                        })
                    })]
                }), (0, K.jsxs)("span", {
                    className: "gpp-time",
                    children: [Kn(h), " / ", Kn(e.duration)]
                }), (0, K.jsx)("span", {
                    style: {
                        flex: 1
                    }
                }), e.plan && e.plan.mode !== "full" && (0, K.jsx)("span", {
                    className: "gpp-badge warn",
                    children: e.plan.mode === "audio-only" ? "\u4EC5\u97F3\u9891" : "\u65E0\u58F0"
                }), (0, K.jsxs)("span", {
                    ref: gpBox,
                    style: {
                        position: "relative"
                    },
                    children: [(0, K.jsx)("button", {
                        className: "gpp-btn",
                        "aria-label": "播放器设置",
                        title: "播放器设置",
                        onClick: () => r(s === "set" ? "" : "set"),
                        children: (0, K.jsx)(xe, {
                            name: "gear"
                        })
                    }), (0, K.jsxs)("div", {
                        className: "gpp-menu gpp-set" + (s === "set" ? " open" : ""),
                        children: [gpGroup("倍速", [.5, .75, 1, 1.25, 1.5, 2].map(c => [c, c === 1 ? "正常" : c + "×"]), e.rate, c => {
                            t.setPlaybackRate(c)
                        }), gpGroup("播放引擎", gpRemux ? [
                            ["mse", "MSE"]
                        ] : [
                            ["webcodecs", "WebCodecs（默认）"],
                            ["mse", "MSE"]
                        ], gpRemux || gpLS("gp_engine") === "mse" ? "mse" : "webcodecs", c => {
                            if (gpRemux) return; // 只有 MSE 可选，不改写普通视频用的引擎偏好
                            try { localStorage.setItem("gp_engine", c) } catch {}
                            Promise.resolve(t.switchBackend(c)).catch(() => {}), gpKeep()
                        }), gpGroup("缓存线程", [
                            ["", "自动"],
                            ["4", "4"],
                            ["8", "8"],
                            ["12", "12"],
                            ["16", "16"]
                        ], gpLS("gp_pthreads") || "", c => {
                            try { localStorage.setItem("gp_pthreads", c) } catch {}
                            gpKeep()
                        }), gpGroup("自动播放（下次打开生效）", [
                            ["1", "开启"],
                            ["0", "关闭"]
                        ], gpLS("gp_autoplay") === "0" ? "0" : "1", c => {
                            try { localStorage.setItem("gp_autoplay", c) } catch {}
                            gpKeep()
                        })]
                    })]
                }), (0, K.jsx)("button", {
                    className: "gpp-btn",
                    "aria-label": "\u7F16\u7801\u4FE1\u606F",
                    title: "\u7F16\u7801\u4E0E\u8BCA\u65AD\u4FE1\u606F (I)",
                    onClick: l,
                    children: (0, K.jsx)(xe, {
                        name: "info"
                    })
                }), (0, K.jsx)("button", {
                    className: "gpp-btn",
                    "aria-label": a ? "\u9000\u51FA\u5168\u5C4F" : "\u5168\u5C4F",
                    title: "\u5168\u5C4F (F)",
                    onClick: n,
                    children: (0, K.jsx)(xe, {
                        name: a ? "exit" : "full"
                    })
                })]
            })]
        })
    }
    var ig = `
.gpp{position:relative;width:100%;height:100%;min-height:200px;background:#000;color:#fff;overflow:hidden;user-select:none;-webkit-user-select:none;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;outline:none;touch-action:manipulation;border-radius:inherit}
.gpp *{box-sizing:border-box}
.gpp-host{width:100%;height:100%;display:block}
.gpp-stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#000}
.gpp-video{width:100%;height:100%;object-fit:contain;background:#000;display:block;pointer-events:none}
.gpp-poster{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;background:#000}
.gpp-poster img{max-width:100%;max-height:100%;object-fit:contain;opacity:.9}
.gpp-poster.audio img{max-width:min(320px,60%);border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.5)}
.gpp-poster.fade{opacity:0;transition:opacity .35s}
.gpp-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;pointer-events:none;text-align:center;padding:16px}
.gpp-spin{width:46px;height:46px;border-radius:50%;border:3px solid rgba(255,255,255,.25);border-top-color:#fff;animation:gppspin .8s linear infinite}
@keyframes gppspin{to{transform:rotate(360deg)}}
.gpp-status{background:rgba(0,0,0,.55);backdrop-filter:blur(6px);padding:5px 12px;border-radius:999px;font-size:12.5px;max-width:90%}
.gpp-status.slow{color:#fcd34d}
.gpp-bigplay{pointer-events:auto;width:76px;height:76px;border-radius:50%;border:0;cursor:pointer;background:rgba(0,0,0,.6);color:#fff;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(6px);transition:transform .15s,background .15s}
.gpp-bigplay:hover{transform:scale(1.07);background:rgba(79,70,229,.9)}
.gpp-bigplay svg{width:34px;height:34px}
.gpp-tip{pointer-events:none;background:rgba(0,0,0,.6);padding:6px 12px;border-radius:10px;font-size:13px}
.gpp-top{position:absolute;left:0;right:0;top:0;padding:10px 14px;background:linear-gradient(rgba(0,0,0,.65),transparent);display:flex;align-items:center;gap:10px;transition:opacity .25s;z-index:3}
.gpp-top .t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:14px}
.gpp-badge{font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.16);white-space:nowrap}
.gpp-badge.warn{background:rgba(245,158,11,.35)}
.gpp-ctl{position:absolute;left:0;right:0;bottom:0;padding:26px 12px 8px;background:linear-gradient(transparent,rgba(0,0,0,.78));transition:opacity .25s;z-index:3}
.gpp.idle .gpp-ctl,.gpp.idle .gpp-top{opacity:0;pointer-events:none}
.gpp.idle{cursor:none}
.gpp-row{display:flex;align-items:center;gap:6px}
.gpp-btn{background:none;border:0;color:#fff;cursor:pointer;width:34px;height:34px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;flex:none;position:relative}
.gpp-btn:hover{background:rgba(255,255,255,.18)}
.gpp-btn:focus-visible{outline:2px solid var(--acc,#3b82f6)}
.gpp-btn svg{width:20px;height:20px}
.gpp-btn.txt{width:auto;padding:0 9px;font-size:12.5px}
.gpp-time{font-variant-numeric:tabular-nums;font-size:12.5px;white-space:nowrap;padding:0 4px}
.gpp-tl{position:relative;height:22px;display:flex;align-items:center;cursor:pointer;touch-action:none;flex:1;min-width:60px}
.gpp-tl .bar{position:relative;width:100%;height:4px;border-radius:3px;background:rgba(255,255,255,.25);transition:height .12s}
.gpp-tl:hover .bar,.gpp-tl.drag .bar{height:6px}
.gpp-tl .buf{position:absolute;top:0;bottom:0;background:rgba(255,255,255,.38);border-radius:3px}
.gpp-tl .pos{position:absolute;left:0;top:0;bottom:0;background:var(--acc,#3b82f6);border-radius:3px}
.gpp-tl .knob{position:absolute;top:50%;width:13px;height:13px;margin:-6.5px 0 0 -6.5px;border-radius:50%;background:#fff;box-shadow:0 0 0 3px rgba(99,102,241,.45);transform:scale(0);transition:transform .12s}
.gpp-tl:hover .knob,.gpp-tl.drag .knob{transform:scale(1)}
.gpp-tl .hint{position:absolute;bottom:20px;transform:translateX(-50%);background:rgba(0,0,0,.8);padding:2px 7px;border-radius:6px;font-size:12px;pointer-events:none;white-space:nowrap}
.gpp-vol{display:flex;align-items:center}
.gpp-vol input{width:0;opacity:0;transition:width .15s,opacity .15s;accent-color:var(--acc,#3b82f6);height:4px;margin:0}
.gpp-vol:hover input,.gpp-vol input:focus{width:74px;opacity:1;margin:0 6px 0 2px}
.gpp-menu{position:absolute;right:0;bottom:40px;background:rgba(24,24,32,.96);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:5px;min-width:96px;box-shadow:0 8px 30px rgba(0,0,0,.5);z-index:5}
.gpp-menu button{display:block;width:100%;text-align:left;background:none;border:0;color:#fff;padding:6px 10px;border-radius:6px;cursor:pointer;font-size:12.5px;white-space:nowrap}
.gpp-menu button:hover{background:rgba(255,255,255,.14)}
.gpp-menu button.on{color:color-mix(in srgb,var(--acc,#3b82f6) 55%,#fff)}
.gpp-menu button[disabled]{opacity:.4;cursor:not-allowed}
.gpp-err{position:absolute;inset:0;z-index:4;background:rgba(0,0,0,.78);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto}
.gpp-err .box{max-width:560px;width:100%;background:rgba(28,28,38,.97);border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:18px 20px}
.gpp-err h3{margin:0 0 8px;font-size:16px;display:flex;gap:8px;align-items:center}
.gpp-err p{margin:0 0 10px;color:#d4d4d8;white-space:pre-wrap;word-break:break-word}
.gpp-err .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.gpp-act{border:0;border-radius:9px;padding:8px 14px;cursor:pointer;background:rgba(255,255,255,.14);color:#fff;font-size:13px;text-decoration:none;display:inline-block}
.gpp-act:hover{background:rgba(255,255,255,.24)}
.gpp-act.pri{background:#4f46e5}.gpp-act.pri:hover{background:var(--acc,#3b82f6)}
.gpp-codec{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px}
.gpp-codec th,.gpp-codec td{text-align:left;padding:4px 6px;border-bottom:1px solid rgba(255,255,255,.1);vertical-align:top}
.gpp-codec th{color:#a1a1aa;font-weight:500;white-space:nowrap}
.gpp-ok{color:#4ade80}.gpp-no{color:#f87171}.gpp-na{color:#a1a1aa}
.gpp-info{position:absolute;left:12px;top:48px;z-index:4;max-width:min(520px,92%);max-height:70%;overflow:auto;background:rgba(20,20,28,.94);border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:12px 14px;font-size:12px}
.gpp-info pre{margin:6px 0 0;white-space:pre-wrap;color:#d4d4d8;font:11.5px/1.5 ui-monospace,Consolas,monospace}
.gpp-vol input[type=range]{touch-action:none;-webkit-appearance:none;appearance:none;background:rgba(255,255,255,.35);border-radius:3px}
.gpp-vol input::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;border-radius:50%;background:#fff;border:0;box-shadow:0 0 0 1px rgba(0,0,0,.2)}
.gpp-vol input::-moz-range-thumb{width:16px;height:16px;border-radius:50%;background:#fff;border:0}
@media (hover:none),(pointer:coarse){.gpp-vol input{width:72px;opacity:1;margin:0 8px 0 2px;height:6px}}
@media (max-width:560px){.gpp-vol{display:flex}.gpp-vol input{width:58px;opacity:1;margin:0 6px 0 0;height:6px}.gpp-row{flex-wrap:nowrap;gap:0}.gpp-time{font-size:11.5px;padding:0 2px}.gpp-btn{width:36px;height:36px}.gpp-btn.txt{padding:0 6px}}
@media (prefers-reduced-motion:reduce){.gpp *{animation-duration:.01ms!important;transition-duration:.01ms!important}}

.gpp-volpop{display:flex;align-items:center}
.gpp-row{flex-wrap:nowrap}.gpp-time{white-space:nowrap}.gpp-btn{flex:none}
.gpp-set{width:236px;max-height:min(330px,60vh);overflow:auto;padding:8px 10px}
.gpp-grp{margin:4px 0 8px}.gpp-gl{font-size:11px;opacity:.6;margin-bottom:4px}
.gpp-gb{display:flex;flex-wrap:wrap;gap:4px}
.gpp-menu .gpp-gb button{width:auto;display:inline-block;padding:4px 9px;background:rgba(255,255,255,.08)}
.gpp-menu .gpp-gb button.on{background:var(--accbg,var(--acc,#3b82f6));color:#fff}
@media (hover:none),(max-width:640px){
.gpp-vol{position:relative}
.gpp-volpop{position:absolute;bottom:42px;left:50%;transform:translateX(-50%);width:40px;height:128px;background:rgba(24,24,32,.96);border-radius:20px;justify-content:center;opacity:0;visibility:hidden;transition:opacity .2s,visibility .2s;z-index:6}
.gpp-vol.open .gpp-volpop{opacity:1;visibility:visible}
.gpp-vol .gpp-volpop input{width:100px;opacity:1;margin:0;transform:rotate(-90deg);flex:none}
}
@media (max-width:400px){.gpp-btn{width:32px}.gpp-time{font-size:10.5px}}

/* ---- 2.0.0(pre_release_2)：Gitpan 风格播放器 ---- */
.gpp{background:#0b0d12;--g-ease:cubic-bezier(.22,.9,.3,1);--g-spring:cubic-bezier(.34,1.56,.64,1)}
.gpp-stage,.gpp-video,.gpp-poster{background:#0b0d12}
.gpp-ctl{left:14px;right:14px;bottom:14px;padding:6px 14px 8px;border-radius:20px;background:rgba(20,23,34,.6);backdrop-filter:blur(20px) saturate(1.7);-webkit-backdrop-filter:blur(20px) saturate(1.7);border:1px solid rgba(255,255,255,.12);box-shadow:0 12px 34px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.08);max-width:980px;margin:0 auto;transition:opacity .35s,transform .5s var(--g-ease)}
.gpp-top{background:none;padding:12px 14px;transition:opacity .35s,transform .5s var(--g-ease)}
.gpp-top .t{flex:0 1 auto;font-weight:600;font-size:13px;padding:6px 14px;border-radius:999px;background:rgba(20,23,34,.6);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,.1)}
.gpp.idle{cursor:none}.gpp.idle .gpp-ctl{transform:translateY(24px)}.gpp.idle .gpp-top{transform:translateY(-14px)}
.gpp-tl{height:24px}
.gpp-tl .bar{height:5px;border-radius:99px;background:rgba(255,255,255,.18);transition:height .22s var(--g-ease)}
.gpp-tl:hover .bar,.gpp-tl.drag .bar{height:8px}
.gpp-tl .buf{background:rgba(255,255,255,.26);border-radius:99px;transition:width .3s linear,left .3s linear}
.gpp-tl .pos{background:linear-gradient(90deg,var(--acc,#3b82f6),var(--acc2,#6366f1));border-radius:99px;box-shadow:0 0 12px color-mix(in srgb,var(--acc,#3b82f6) 60%,transparent);transition:width .25s linear}
.gpp-tl .knob{width:15px;height:15px;margin:-7.5px 0 0 -7.5px;box-shadow:0 0 0 4px color-mix(in srgb,var(--acc,#3b82f6) 45%,transparent);transition:transform .25s var(--g-spring),left .25s linear}
.gpp-tl.drag .pos,.gpp-tl.drag .knob{transition:transform .25s var(--g-spring)}
.gpp-tl .hint{bottom:24px;border-radius:999px;padding:3px 10px;background:rgba(20,23,34,.92);border:1px solid rgba(255,255,255,.12)}
.gpp-row{gap:4px}
.gpp-btn{width:38px;height:38px;border-radius:50%;transition:background .2s,transform .25s var(--g-spring),opacity .2s}
.gpp-btn:hover{background:rgba(255,255,255,.14)}.gpp-btn:active{transform:scale(.85)}.gpp-btn[disabled]{opacity:.4}
.gpp-row>.gpp-btn:first-child{width:42px;height:42px;margin-right:2px;background:linear-gradient(135deg,var(--acc,#3b82f6),var(--acc2,#6366f1));box-shadow:0 6px 18px color-mix(in srgb,var(--acc,#3b82f6) 45%,transparent)}
.gpp-row>.gpp-btn:first-child:hover{transform:scale(1.08);filter:brightness(1.08)}
.gpp-btn.gpp-skip svg{width:23px;height:23px}
.gpp-ic{display:flex;width:20px;height:20px;animation:gppPop .4s var(--g-spring)}
.gpp-time{font-size:12.5px;padding:0 8px;opacity:.9}
.gpp-menu{bottom:48px;border-radius:18px;background:rgba(22,24,36,.92);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);box-shadow:0 16px 44px rgba(0,0,0,.5);transform-origin:bottom right;animation:gppMenu .3s var(--g-ease) both}
.gpp-menu .gpp-gb button{border-radius:999px;transition:background .2s,transform .2s}.gpp-menu .gpp-gb button:active{transform:scale(.92)}
.gpp-menu .gpp-gb button.on{background:linear-gradient(135deg,var(--acc,#3b82f6),var(--acc2,#6366f1));color:#fff}
.gpp-bigplay{background:linear-gradient(135deg,var(--acc,#3b82f6),var(--acc2,#6366f1));box-shadow:0 12px 36px color-mix(in srgb,var(--acc,#3b82f6) 45%,transparent);animation:gppPop .45s var(--g-spring);transition:transform .25s var(--g-spring)}
.gpp-bigplay:hover{background:linear-gradient(135deg,var(--acc,#3b82f6),var(--acc2,#6366f1));transform:scale(1.1)}
.gpp-spin{border-color:rgba(255,255,255,.16);border-top-color:var(--acc,#3b82f6);border-right-color:var(--acc2,#6366f1)}
.gpp-status{border:1px solid rgba(255,255,255,.1)}
.gpp-tip{font-size:15px;font-weight:600;padding:10px 18px;border-radius:999px;animation:gppTip .5s var(--g-ease) both}
.gpp-info,.gpp-err .box{border-radius:18px;animation:gppMenu .32s var(--g-ease) both}
.gpp-act{border-radius:999px;transition:background .2s,transform .2s}.gpp-act:active{transform:scale(.95)}
.gpp-act.pri{background:linear-gradient(135deg,var(--acc,#3b82f6),var(--acc2,#6366f1))}
.gpp:fullscreen .gpp-ctl{bottom:22px}
@keyframes gppPop{0%{transform:scale(.4);opacity:0}100%{transform:scale(1);opacity:1}}
.gpp-menu.gpp-set{animation:none;opacity:0;visibility:hidden;pointer-events:none;transform:translateY(10px) scale(.94);transition:opacity .2s,transform .3s var(--g-ease,ease),visibility 0s .3s}
.gpp-menu.gpp-set.open{opacity:1;visibility:visible;pointer-events:auto;transform:none;transition:opacity .2s,transform .3s var(--g-ease,ease),visibility 0s}
@keyframes gppMenu{from{opacity:0;transform:translateY(10px) scale(.94)}to{opacity:1;transform:none}}
@keyframes gppTip{0%{opacity:0;transform:scale(.8)}30%{opacity:1;transform:scale(1.05)}100%{opacity:1;transform:none}}
@media (max-width:640px){.gpp-ctl{left:6px;right:6px;bottom:6px;padding:2px 8px 6px;border-radius:16px}.gpp-top{padding:8px}.gpp-menu{bottom:44px}}
@media (max-width:560px){.gpp-row{gap:0}.gpp-btn{width:34px;height:36px}.gpp-btn.gpp-skip{display:none}.gpp-row>.gpp-btn:first-child{width:38px;height:38px;margin-right:4px}.gpp-time{padding:0 4px}}
`,
        nc = !1;

    function Op() {
        if (nc || typeof document > "u") return;
        if (document.getElementById("gpp-style")) {
            nc = !0;
            return
        }
        let t = document.createElement("style");
        t.id = "gpp-style", t.textContent = ig, document.head.appendChild(t), nc = !0
    }
    var Et = ft(zt(), 1),
        lg = {
            state: "initializing",
            currentTime: 0,
            duration: 0,
            buffered: [],
            volume: 1,
            muted: !1,
            rate: 1,
            backend: null,
            error: null,
            report: null,
            plan: null,
            info: null,
            file: null,
            wantPlay: !0,
            slow: !1,
            autoplayBlocked: !1,
            seekTarget: null,
            notice: "",
            warnings: [],
            availableBackends: [],
            source: null,
            sessionId: ""
        },
        ug = () => () => {},
        sg = () => lg;

    function Up({
        source: t,
        autoplay: e = !0,
        onClose: a,
        controllerOptions: n,
        onController: i,
        poster: l
    }) {
        let u = (0, it.useRef)(null),
            s = (0, it.useRef)(null),
            [r, o] = (0, it.useState)(null),
            [d, h] = (0, it.useState)(!0),
            [c, p] = (0, it.useState)(!1),
            [b, g] = (0, it.useState)(!1),
            [E, y] = (0, it.useState)(""),
            m = (0, it.useRef)(null),
            v = (0, it.useRef)(null),
            S = (0, it.useRef)({
                t: 0,
                x: 0
            }),
            A = (0, it.useRef)({
                controllerOptions: n,
                autoplay: e,
                onController: i
            });
        A.current = {
            controllerOptions: n,
            autoplay: e,
            onController: i
        }, (0, it.useEffect)(() => {
            Op()
        }, []), (0, it.useEffect)(() => {
            let w = new as(A.current.controllerOptions);
            return w.attach(s.current), o(w), A.current.onController?.(w), w.open(t, {
                autoplay: A.current.autoplay
            }).catch(() => {}), u.current?.focus({
                preventScroll: !0
            }), () => {
                A.current.onController?.(null), w.destroy(), o(null)
            }
        }, [t.url, t.blob, t.fileId, t.name]);
        let x = (0, it.useSyncExternalStore)(r ? r.subscribe : ug, r ? r.getSnapshot : sg),
            M = (0, it.useCallback)(w => {
                y(w), v.current && clearTimeout(v.current), v.current = setTimeout(() => y(""), 1200)
            }, []),
            R = (0, it.useCallback)(() => {
                h(!0), m.current && clearTimeout(m.current), m.current = setTimeout(() => h(!1), 3e3)
            }, []);
        (0, it.useEffect)(() => () => {
            m.current && clearTimeout(m.current), v.current && clearTimeout(v.current)
        }, []), (0, it.useEffect)(() => {
            let w = () => p(!!(document.fullscreenElement || document.webkitFullscreenElement));
            return document.addEventListener("fullscreenchange", w), document.addEventListener("webkitfullscreenchange", w), () => {
                document.removeEventListener("fullscreenchange", w), document.removeEventListener("webkitfullscreenchange", w)
            }
        }, []);
        let z = (0, it.useCallback)(() => {
                let w = u.current,
                    C = document;
                C.fullscreenElement || C.webkitFullscreenElement ? (C.exitFullscreen || C.webkitExitFullscreen).call(C) : (w.requestFullscreen || w.webkitRequestFullscreen)?.call(w)
            }, []),
            O = ["initializing", "loading-metadata", "loading-first-frame", "buffering", "seeking", "switching-backend"].includes(x.state),
            F = x.state === "error" || x.state === "unsupported",
            Dt = !d && x.state === "playing" && !F,
            za = x.plan?.mode === "audio-only",
            Rt = l || t.poster,
            lt = za && !!Rt && (["initializing", "loading-metadata", "loading-first-frame", "switching-backend", "unsupported", "error"].includes(x.state) || za),
            It = w => {
                if (!r) return;
                let C = x.seekTarget ?? x.currentTime;
                r.seek(C + w), M((w > 0 ? "+" : "") + w + " \u79D2")
            },
            te = w => {
                if (!r || w.target.tagName === "INPUT") return;
                R();
                let C = w.key,
                    de = x.duration;
                if (C === " " || C === "k" || C === "K") w.preventDefault(), r.togglePlay();
                else if (C === "ArrowLeft") w.preventDefault(), It(-5);
                else if (C === "ArrowRight") w.preventDefault(), It(5);
                else if (C === "j" || C === "J") It(-10);
                else if (C === "l" || C === "L") It(10);
                else if (C === "ArrowUp") w.preventDefault(), r.setVolume(x.volume + .05), M("\u97F3\u91CF " + Math.round(Math.min(1, x.volume + .05) * 100) + "%");
                else if (C === "ArrowDown") w.preventDefault(), r.setVolume(x.volume - .05), M("\u97F3\u91CF " + Math.round(Math.max(0, x.volume - .05) * 100) + "%");
                else if (C === "m" || C === "M") r.setMuted(!x.muted);
                else if (C === "f" || C === "F") z();
                else if (C === "i" || C === "I") g(he => !he);
                else if (C === "Home") r.seek(0);
                else if (C === "End") r.seek(de);
                else if (/^[0-9]$/.test(C) && de) r.seek(de * +C / 10);
                else if (C === ">" || C === ".") {
                    let he = Math.min(2, x.rate + .25);
                    r.setPlaybackRate(he), M(he + "\xD7")
                } else if (C === "<" || C === ",") {
                    let he = Math.max(.25, x.rate - .25);
                    r.setPlaybackRate(he), M(he + "\xD7")
                } else C === "Escape" && !document.fullscreenElement && a && a()
            },
            rt = w => {
                if (r)
                    if (R(), u.current?.focus({
                            preventScroll: !0
                        }), w.pointerType === "touch") {
                        let C = Date.now(),
                            de = u.current.getBoundingClientRect(),
                            he = (w.clientX - de.left) / de.width;
                        C - S.current.t < 300 ? (S.current.t = 0, he < .33 ? It(-10) : he > .67 ? It(10) : r.togglePlay()) : (S.current = {
                            t: C,
                            x: he
                        }, h(Np => !Np))
                    } else r.togglePlay(), M(x.state === "playing" ? "❚❚" : "▶")
            };
        return (0, Et.jsxs)("div", {
            ref: u,
            className: "gpp" + (Dt ? " idle" : ""),
            tabIndex: 0,
            onKeyDown: te,
            onMouseMove: R,
            onPointerDown: R,
            "aria-label": "\u89C6\u9891\u64AD\u653E\u5668",
            children: [(0, Et.jsx)("div", {
                ref: s,
                className: "gpp-stage",
                onPointerUp: rt,
                onDoubleClick: w => {
                    w.pointerType !== "touch" && z()
                }
            }), lt && (0, Et.jsx)("div", {
                className: "gpp-poster" + (za ? " audio" : ""),
                children: (0, Et.jsx)("img", {
                    src: Rt,
                    alt: ""
                })
            }), !F && r && (0, Et.jsx)(xp, {
                snap: x,
                onPlay: () => {
                    r.play()
                }
            }), E && (0, Et.jsx)("div", {
                className: "gpp-center",
                children: (0, Et.jsx)("div", {
                    className: "gpp-tip",
                    children: E
                }, E)
            }), b && (0, Et.jsxs)("div", {
                className: "gpp-info",
                onClick: w => w.stopPropagation(),
                children: [(0, Et.jsx)(is, {
                    report: x.report,
                    info: x.info
                }), x.warnings.length > 0 && (0, Et.jsx)("pre", {
                    children: x.warnings.join("\n")
                }), (0, Et.jsx)("pre", {
                    children: r ? rg(r) : ""
                })]
            }), F && r && (0, Et.jsx)(Cp, {
                snap: x,
                onRetry: () => {
                    r.retry()
                },
                onClose: a,
                downloadUrl: t.downloadUrl,
                onSwitch: w => {
                    r.switchBackend(w).catch(() => {})
                }
            }), r && !F && (0, Et.jsx)(Rp, {
                ctrl: r,
                snap: x,
                fullscreen: c,
                onFullscreen: z,
                onClose: a,
                onToggleInfo: () => g(w => !w),
                onPreview: () => {}
            }), !r && O && null]
        })
    }

function ps(n) {
        let s = n && n.speed,
            f = v => v == null ? "--" : v.toFixed(1),
            m = v => v == null ? "--" : v.toFixed(2),
            c = typeof navigator < "u" ? navigator.connection : null,
            out = ["网络连接速度（只统计实际从网络收到的有效媒体数据；浏览器缓存命中、重复和被取消的请求都不计入）", s ? `  实时速度：${f(s.rtMbps)} Mbps（${m(s.rtMBps)} MB/s，最近 3 秒）` : "  实时速度：--", s ? `  平均速度：${f(s.avgMbps)} Mbps（${m(s.avgMBps)} MB/s，最近 30 秒）` : "  平均速度：--", s ? `  峰值速度：${f(s.peakMbps)} Mbps（${m(s.peakMBps)} MB/s，2 秒窗口）` : "  峰值速度：--", s ? `  浏览器接收：${m(s.rtMBps)} MB/s · 缓存读取：${m(s.cacheMBps)} MB/s · 上游下载（Worker←GitHub）：${s.upMBps == null ? "--" : m(s.upMBps) + " MB/s"}` : "  浏览器接收：-- · 缓存读取：-- · 上游下载：--", s ? `  有效数据：${s.totalMB.toFixed(1)} MB（其中经 Worker 从 GitHub 读取 ${s.upMB.toFixed(1)} MB）` : "  有效数据：--"];
        return c && out.push(`  系统估计（navigator.connection，不是实测）：${c.effectiveType || "?"}${c.downlink ? " · 估计下行 " + c.downlink + " Mbps" : ""}${c.rtt ? " · RTT " + c.rtt + " ms" : ""}`), out
    }
        function rg(t) {
        let e = t.getDiagnostics(),
            a = e.metrics,
            n = e.network,
            i = u => u === null ? "\u2014" : u + " ms",
            l = u => ((u || 0) / 1048576).toFixed(2) + " MB";
        return [`\u4F1A\u8BDD ${a.sessionId} \xB7 \u540E\u7AEF ${a.backend||"\u2014"} \xB7 \u72B6\u6001 ${a.state}`, ...ps(n), `\u521D\u59CB\u5316 ${i(a.initMs)} \xB7 \u5143\u6570\u636E ${i(a.metadataMs)} \xB7 \u9996\u5E27 ${i(a.firstFrameMs)} \xB7 \u70B9\u51FB\u5230\u64AD\u653E ${i(a.clickToPlayMs)}`, `\u7F13\u51B2 ${a.bufferingCount} \u6B21 / ${a.bufferingTotalMs} ms \xB7 Seek ${a.seekCount} \u6B21\uFF08\u6062\u590D ${a.seekRecoveryMs.join(",")||"\u2014"} ms\uFF09\xB7 \u89E3\u7801\u5931\u8D25 ${a.decodeFailures}`, n.requests !== void 0 ? `\u8BF7\u6C42 ${n.requests} \xB7 206 ${n.status206} \xB7 200\u56DE\u9000 ${n.status200Fallback} \xB7 \u7F13\u5B58\u547D\u4E2D ${n.cacheHits} \xB7 \u5408\u5E76 ${n.coalesced} \xB7 \u53D6\u6D88 ${n.cancelled} \xB7 \u91CD\u8BD5 ${n.retries} \xB7 HTTP2\u9519\u8BEF ${n.http2Errors}` : "", n.requests !== void 0 ? `\u5B57\u8282\uFF1A\u63A5\u6536 ${l(n.upstreamReceivedBytes)} \xB7 \u6709\u7528 ${l(n.usefulBytes)} \xB7 \u4E22\u5F03 ${l(n.discardedBytes)} \xB7 \u4E0B\u53D1 ${l(n.downstreamBytes)} \xB7 \u7F13\u5B58 ${l(n.cacheBytes)}/${l(n.cacheLimit)}` : "", `\u540E\u7AEF\uFF1A${JSON.stringify(e.backendStats)}`].filter(Boolean).join(`
`)
    }
    var Bp = ft(zt(), 1),
        og = "2.0.0(pre_release_3)";

    function cg(t, e) {
        let a = (0, _p.createRoot)(t),
            n = null,
            i = e.poster,
            l = !1,
            u = () => {
                l || a.render((0, Bp.jsx)(Up, {
                    source: e,
                    autoplay: e.autoplay !== !1,
                    poster: i,
                    onClose: e.onClose,
                    onController: s => {
                        n = s
                    }
                }))
            };
        return u(), {
            setPoster(s) {
                i = s, u()
            },
            controller: () => n,
            destroy() {
                if (!l) {
                    l = !0;
                    try {
                        a.unmount()
                    } catch {}
                }
            }
        }
    }
    globalThis.GPPlayer = {
        mount: cg,
        version: og
    };
})();