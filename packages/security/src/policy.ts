import { normalizeText } from '@dream_engine/core';
import { classifyAction, type ActionClassification, type ConsequentialCategory } from './approval.js';

/** A declarative per-site rule: patterns that are consequential on a matching origin. */
export interface SiteRule {
  /** Origin/domain to match (e.g. `example.com` or `https://shop.example.com`). Matched case-insensitively; a bare domain also matches its subdomains. */
  match: string;
  /** Categories that are always consequential on this site, regardless of text. */
  categories?: ConsequentialCategory[];
  /** Extra keyword patterns (e.g. site-specific or localised) scoped to this site. */
  patterns?: Array<{ category: ConsequentialCategory; patterns: RegExp[] }>;
  /** Optional human-readable note shown in classification reasons. */
  note?: string;
}

/** A localisation table: one entry per language, with keyword patterns per category. */
export interface LocalizationEntry {
  /** BCP-47 language tag (e.g. `fr`, `es`, `zh`). */
  locale: string;
  patterns: Array<{ category: ConsequentialCategory; patterns: RegExp[] }>;
}

/** Context passed to the policy engine when classifying an action. */
export interface PolicyContext {
  /** Page URL, used to match per-site rules. */
  url?: string;
  /** Detected or configured locale for localised keyword matching. */
  locale?: string;
  /** True when the element carries an explicit `data-bw-consequential` hint. */
  hint?: boolean;
}

/** The explicit hint attribute an element can carry to mark itself consequential. */
export const CONSEQUENTIAL_HINT_ATTRIBUTE = 'data-bw-consequential';

/**
 * Reads the `data-bw-consequential` hint from a set of element attribute names.
 * Returns the hint value (truthy string) when present, or `false`.
 */
export function hintFromAttributes(attributes: Iterable<[string, string | null]>): boolean {
  for (const [name] of attributes) {
    if (name === CONSEQUENTIAL_HINT_ATTRIBUTE) {
      // Any presence (even empty) marks the element consequential; a value adds a reason.
      return true;
    }
  }
  return false;
}

export interface SecurityPolicyEngineOptions {
  /** Declarative per-site rules. */
  sites?: SiteRule[];
  /** Localisation tables. When omitted, the built-in tables are used. */
  localizations?: LocalizationEntry[];
}

/**
 * Unified security policy engine (R8). Combines four classification sources, in priority order:
 *
 * 1. An explicit `data-bw-consequential` hint on the element (highest priority).
 * 2. Declarative per-site rules matched against the page URL.
 * 3. Localised keyword tables matched against the detected locale.
 * 4. The default English keyword rules.
 *
 * This replaces pure keyword classification with a declarative, per-site, localised policy.
 */
export class SecurityPolicyEngine {
  private readonly sites: SiteRule[];
  private readonly localizations: Map<string, LocalizationEntry>;

  constructor(options: SecurityPolicyEngineOptions = {}) {
    this.sites = options.sites ?? [];
    this.localizations = new Map();
    const tables = options.localizations ?? DEFAULT_LOCALIZATIONS;
    for (const entry of tables) this.localizations.set(entry.locale.toLowerCase(), entry);
  }

  /** Adds or replaces a per-site rule. */
  addSiteRule(rule: SiteRule): void {
    this.sites.push(rule);
  }

  /** Returns the localisation tables in use (for inspection/testing). */
  getLocalizations(): LocalizationEntry[] {
    return [...this.localizations.values()];
  }

  /** Matches a URL against the configured per-site rules. Returns the first matching rule. */
  matchSite(url?: string): SiteRule | undefined {
    if (!url) return undefined;
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return undefined;
    }
    for (const rule of this.sites) {
      const m = rule.match.toLowerCase();
      if (host === m || host.endsWith(`.${m}`) || host.includes(m)) return rule;
    }
    return undefined;
  }

  /**
   * Classifies an action using the full policy: hint, per-site rules, localised keywords and defaults.
   * Always returns at least the default keyword classification merged with policy-specific findings.
   */
  classify(texts: Array<string | undefined | null>, context: PolicyContext = {}): ActionClassification {
    const base = classifyAction(...texts);
    const categories = new Set<ConsequentialCategory>(base.categories);
    const reasons = [...base.reasons];

    // 1. Explicit hint — highest priority.
    if (context.hint) {
      categories.add('destructive');
      reasons.push(`explicit ${CONSEQUENTIAL_HINT_ATTRIBUTE} hint on the element`);
    }

    // 2. Per-site declarative rules.
    const site = this.matchSite(context.url);
    if (site) {
      for (const cat of site.categories ?? []) {
        categories.add(cat);
        reasons.push(`site rule "${site.match}" marks ${cat}`);
      }
      for (const group of site.patterns ?? []) {
        const text = normalizeText(texts.filter(Boolean).join(' '));
        for (const pattern of group.patterns) {
          const m = pattern.exec(text);
          if (m) {
            categories.add(group.category);
            reasons.push(`site rule "${site.match}": "${m[0]}" suggests ${group.category}`);
            break;
          }
        }
      }
      if (site.note && !reasons.includes(site.note)) reasons.push(site.note);
    }

    // 3. Localised keyword tables.
    const locale = context.locale?.toLowerCase();
    if (locale) {
      // Try the exact locale, then the base language (e.g. `fr-CA` → `fr`).
      const entry = this.localizations.get(locale) ?? (locale.includes('-') ? this.localizations.get(locale.split('-')[0]!) : undefined);
      if (entry) {
        const text = normalizeText(texts.filter(Boolean).join(' '));
        for (const group of entry.patterns) {
          for (const pattern of group.patterns) {
            const m = pattern.exec(text);
            if (m) {
              categories.add(group.category);
              reasons.push(`localised (${entry.locale}): "${m[0]}" suggests ${group.category}`);
              break;
            }
          }
        }
      }
    }

    return { consequential: categories.size > 0, categories: [...categories], reasons: dedupe(reasons) };
  }
}

function dedupe(items: string[]): string[] {
  return [...new Set(items)];
}

/**
 * Built-in localisation tables. These extend the default English keywords with
 * common non-English terms for consequential actions, addressing R8's false
 * negatives on non-English controls. English is the default (see approval.ts).
 */
export const DEFAULT_LOCALIZATIONS: LocalizationEntry[] = [
  {
    locale: 'fr',
    patterns: [
      { category: 'purchase', patterns: [/\b(acheter|commander|passer (votre )?commande|paiement|payer maintenant|souscrire|valider la commande|réserver)\b/] },
      { category: 'financial', patterns: [/\b(virement|retirer|paiement|don|confirmer le paiement|autoriser le paiement)\b/] },
      { category: 'account-deletion', patterns: [/\b(supprimer|fermer|désactiver|résilier) (mon |votre )?compte\b/] },
      { category: 'destructive', patterns: [/\b(supprimer|retirer|effacer|détruire|annuler l'abonnement|désabonner)\b/] },
      { category: 'messaging', patterns: [/\b(envoyer|répondre|publier un commentaire|envoyer un message|transférer|partager)\b/] },
      { category: 'publishing', patterns: [/\b(publier|mettre en ligne|déployer|rendre public|soumettre à l'examen)\b/] },
      {
        category: 'authentication-change',
        patterns: [/\b(changer|réinitialiser) (mon |votre )?mot de passe\b/, /\bdésactiver (l'authentification à deux facteurs|la double authentification)\b/],
      },
      { category: 'form-submission', patterns: [/\b(soumettre|confirmer|s'inscrire|s'enregistrer|accepter et continuer|j'accepte)\b/] },
    ],
  },
  {
    locale: 'es',
    patterns: [
      { category: 'purchase', patterns: [/\b(comprar|finalizar compra|realizar el pedido|pagar ahora|suscribirse|confirmar (el )?pedido|reservar)\b/] },
      { category: 'financial', patterns: [/\b(transferir|retirar|pago|donar|confirmar el pago|autorizar el pago)\b/] },
      { category: 'account-deletion', patterns: [/\b(eliminar|cerrar|desactivar|dar de baja) (mi |su )?cuenta\b/] },
      { category: 'destructive', patterns: [/\b(eliminar|quitar|borrar|destruir|cancelar suscripción|darse de baja)\b/] },
      { category: 'messaging', patterns: [/\b(enviar|responder|publicar comentario|enviar mensaje|reenviar|compartir)\b/] },
      { category: 'publishing', patterns: [/\b(publicar|publicar en línea|desplegar|hacer público|enviar para revisión)\b/] },
      { category: 'authentication-change', patterns: [/\b(cambiar|restablecer) (mi |su )?contraseña\b/] },
      { category: 'form-submission', patterns: [/\b(enviar|confirmar|registrarse|aceptar y continuar|acepto)\b/] },
    ],
  },
  {
    locale: 'de',
    patterns: [
      { category: 'purchase', patterns: [/\b(kaufen|bestellen|kasse|jetzt bezahlen|abonnieren|bestellung bestätigen|buchen)\b/] },
      { category: 'financial', patterns: [/\b(überweisen|abheben|zahlung|spenden|zahlung bestätigen|zahlung autorisieren)\b/] },
      { category: 'account-deletion', patterns: [/\b(löschen|schließen|deaktivieren) (mein |Ihr )?Konto\b/] },
      { category: 'destructive', patterns: [/\b(löschen|entfernen|löschen|zerstören|abonnement kündigen|abbestellen)\b/] },
      { category: 'messaging', patterns: [/\b(senden|antworten|kommentar posten|nachricht senden|teilen)\b/] },
      { category: 'publishing', patterns: [/\b(veröffentlichen|online stellen|deployen|öffentlich machen|zur prüfung einreichen)\b/] },
      { category: 'authentication-change', patterns: [/\b(ändern|zurücksetzen) (mein |Ihr )?Passwort\b/] },
      { category: 'form-submission', patterns: [/\b(absenden|bestätigen|registrieren|einverstanden und fortfahren|ich stimme zu)\b/] },
    ],
  },
  {
    locale: 'zh',
    patterns: [
      { category: 'purchase', patterns: [/(购买|下单|结算|立即付款|订阅|确认订单|预订)/] },
      { category: 'financial', patterns: [/(转账|提现|付款|支付|捐款|确认付款|授权付款)/] },
      { category: 'account-deletion', patterns: [/(删除|关闭|停用|注销)(我的|你的)?账户/] },
      { category: 'destructive', patterns: [/(删除|移除|清除|销毁|取消订阅|退订)/] },
      { category: 'messaging', patterns: [/(发送|回复|发布评论|发送消息|转发|分享)/] },
      { category: 'publishing', patterns: [/(发布|上线|部署|公开|提交审核)/] },
      { category: 'authentication-change', patterns: [/(修改|重置)(我的|你的)?密码/, /(关闭|禁用)双因素验证/] },
      { category: 'form-submission', patterns: [/(提交|确认|注册|同意并继续|我同意)/] },
    ],
  },
  {
    locale: 'pt',
    patterns: [
      { category: 'purchase', patterns: [/\b(comprar|finalizar compra|fazer o pedido|pagar agora|assinar|confirmar (o )?pedido|reservar)\b/] },
      { category: 'financial', patterns: [/\b(transferir|retirar|pagamento|doar|confirmar o pagamento|autorizar o pagamento)\b/] },
      { category: 'account-deletion', patterns: [/\b(excluir|fechar|desativar) (minha |sua )?conta\b/] },
      { category: 'destructive', patterns: [/\b(excluir|remover|apagar|destruir|cancelar assinatura|desassinar)\b/] },
      { category: 'messaging', patterns: [/\b(enviar|responder|publicar comentário|enviar mensagem|reencaminhar|compartilhar)\b/] },
      { category: 'publishing', patterns: [/\b(publicar|colocar online|deployar|tornar público|submeter para revisão)\b/] },
      { category: 'authentication-change', patterns: [/\b(alterar|redefinir) (minha |sua )?senha\b/] },
      { category: 'form-submission', patterns: [/\b(submeter|confirmar|registrar-se|aceitar e continuar|aceito)\b/] },
    ],
  },
  {
    locale: 'it',
    patterns: [
      { category: 'purchase', patterns: [/\b(acquistare|ordine|checkout|paga ora|abbonarsi|conferma ordine|prenota)\b/] },
      { category: 'financial', patterns: [/\b(trasferire|ritirare|pagamento|donare|conferma pagamento|autorizza pagamento)\b/] },
      { category: 'account-deletion', patterns: [/\b(eliminare|chiudere|disattivare) (il mio |il tuo )?account\b/] },
      { category: 'destructive', patterns: [/\b(eliminare|rimuovere|cancellare|annullare abbonamento|disiscrivi)\b/] },
      { category: 'messaging', patterns: [/\b(inviare|rispondere|pubblicare commento|inviare messaggio|inoltrare|condividere)\b/] },
      { category: 'publishing', patterns: [/\b(pubblicare|mettere online|deploy|rendere pubblico|inviare per revisione)\b/] },
      { category: 'authentication-change', patterns: [/\b(cambiare|reimpostare) (la mia |la tua )?password\b/] },
      { category: 'form-submission', patterns: [/\b(inviare|confermare|registrarsi|accetta e continua|accetto)\b/] },
    ],
  },
  {
    locale: 'nl',
    patterns: [
      { category: 'purchase', patterns: [/\b(koop|bestel|afrekenen|nu betalen|abonneren|bestelling bevestigen|boeken)\b/] },
      { category: 'financial', patterns: [/\b(overmaken|ophalen|betaling|doneren|betaling bevestigen|betaling autoriseren)\b/] },
      { category: 'account-deletion', patterns: [/\b(verwijderen|sluiten|deactiveren) (mijn |uw )?account\b/] },
      { category: 'destructive', patterns: [/\b(verwijderen|verwijderen|wissen|abonnement opzeggen|afmelden)\b/] },
      { category: 'messaging', patterns: [/\b(versturen|beantwoorden|commentaar plaatsen|bericht versturen|doorsturen|delen)\b/] },
      { category: 'publishing', patterns: [/\b(publiceren|online zetten|deployen|openbaar maken|inzenden voor beoordeling)\b/] },
      { category: 'authentication-change', patterns: [/\b(wijzigen|resetten) (mijn |uw )?wachtwoord\b/] },
      { category: 'form-submission', patterns: [/\b(verzenden|bevestigen|registreren|accepteren en doorgaan|ik akkoord)\b/] },
    ],
  },
  {
    locale: 'ru',
    patterns: [
      { category: 'purchase', patterns: [/(купить|заказать|оплатить|оплатить сейчас|подписаться|подтверждать заказ|забронировать)/] },
      { category: 'financial', patterns: [/(перевести|снять|оплата|жертвовать|подтвердить оплату|разрешить оплату)/] },
      { category: 'account-deletion', patterns: [/(удалить|закрыть|деактивировать)( мой | ваш )?аккаунт/] },
      { category: 'destructive', patterns: [/(удалить|удалить|стереть|уничтожить|отменить подписку|отписаться)/] },
      { category: 'messaging', patterns: [/(отправить|ответить|оставить комментарий|отправить сообщение|перейти|поделиться)/] },
      { category: 'publishing', patterns: [/(опубликовать|опубликовать|развернуть|сделать публичным|направить на проверку)/] },
      { category: 'authentication-change', patterns: [/(изменить|сбросить)( мой | ваш )?пароль/] },
      { category: 'form-submission', patterns: [/(отправить|подтвердить|зарегистрироваться|согласиться и продолжить|согласен)/] },
    ],
  },
  {
    locale: 'ja',
    patterns: [
      { category: 'purchase', patterns: [/(購入|注文|決済|今すぐ支払う|登録|注文を確認|予約)/] },
      { category: 'financial', patterns: [/(振り込む|引き出す|支払い|寄付|支払いを確認|支払いを承認)/] },
      { category: 'account-deletion', patterns: [/(削除|閉鎖|無効化)( 私の| あなたの)?アカウント/] },
      { category: 'destructive', patterns: [/(削除|取り除く|消去|破棄| subscription を解約|キャンセル)/] },
      { category: 'messaging', patterns: [/(送信|返信|コメントを投稿|メッセージを送信|転送|共有)/] },
      { category: 'publishing', patterns: [/(公開|オンラインにする|デプロイ|公開する|審査に提出)/] },
      { category: 'authentication-change', patterns: [/(変更|リセット)( 私の| あなたの)?パスワード/] },
      { category: 'form-submission', patterns: [/(送信|確認|登録|同意して続行|同意する)/] },
    ],
  },
  {
    locale: 'ko',
    patterns: [
      { category: 'purchase', patterns: [/(구매|주문|결제|지금 결제|구독|주문 확인|예약)/] },
      { category: 'financial', patterns: [/(이체|출금|결제|기부|결제 확인|결제 승인)/] },
      { category: 'account-deletion', patterns: [/(삭제|닫기|비활성화)( 내| 귀하의)?계정/] },
      { category: 'destructive', patterns: [/(삭제|제거|지우기|삭제|구독 취소|탈퇴)/] },
      { category: 'messaging', patterns: [/(전송|답장|댓글 게시|메시지 전송|전달|공유)/] },
      { category: 'publishing', patterns: [/(게시|온라인으로 전환|배포|공개|검토 제출)/] },
      { category: 'authentication-change', patterns: [/(변경|초기화)( 내| 귀하의)?비밀번호/] },
      { category: 'form-submission', patterns: [/(제출|확인|등록|동의하고 계속|동의)/] },
    ],
  },
  {
    locale: 'ar',
    patterns: [
      { category: 'purchase', patterns: [/(اشترِ|اشتري|أكمل الطلب|ادفع الآن|اشترك|تأكيد الطلب|احجز)/] },
      { category: 'financial', patterns: [/(حوّل|سحب|دفع|تبرّع|تأكيد الدفع|authorize الدفع)/] },
      { category: 'account-deletion', patterns: [/(احذف|أغلق|عطّل)( حسابي| حسابك)/] },
      { category: 'destructive', patterns: [/(احذف|أزل|محو|إتلاف|إلغاء الاشتراك|إلغاء التسجيل)/] },
      { category: 'messaging', patterns: [/(أرسل|رد|انشر تعليق|أرسل رسالة|أعد توجيه|شارك)/] },
      { category: 'publishing', patterns: [/(انشر|انشر عبر الإنترنت|نشر|اجعل عامًا|أرسل للمراجعة)/] },
      { category: 'authentication-change', patterns: [/(غيّر|أعد تعيين)( كلمة المرور)/] },
      { category: 'form-submission', patterns: [/(أرسل|أكد|سجّل|وافق وتابع|أوافق)/] },
    ],
  },
];
