# Azərbaycan dilində AI keyfiyyət testi (eval)

28 nümunə: 10 xülasə (`summarize`), 10 test sualı (`quiz`), 8 sitat (`cite`). Mənbə mətnləri orijinaldır (tarix, fizika, iqtisadiyyat, biologiya, proqramlaşdırma, hüquq, ədəbiyyat). Xülasə və test nümunələri eyni 10 mətni paylaşır.

## İşə salmaq

```
npm run eval:az -- --dry     # yalnız datasetin yoxlanışı (şəbəkə yoxdur)
AI_BASE_URL=... AI_API_KEY=... AI_CHAT_MODEL=... npm run eval:az
npm run eval:az -- --judge   # əlavə: LLM hakimi, sədaqət 1-5 (standart: sönülü)
npm run eval:az -- --strict  # uğursuzluq olduqda çıxış kodu 1
```

Hesabat: `evals/az/report-<tarix>.md`. Açar heç vaxt çap olunmur. Skript tətbiqin real prompt-larından istifadə edir (`PROMPT_TEMPLATES`, `wrapUntrusted`, RAG `SYSTEM_RULES`).

## Nə ölçülür

- Dil: Azərbaycan dili (əlifba/stop-söz evristikası; rus və türk-yalnız işarələri rədd edilir).
- `must_include` əhatəsi (xülasə/sitat 60%, test 50%) və `must_not_include`.
- Test: JSON etibarlılığı, sual sayı (5), 4 variant, düzgün cavabın mənbədə olması.
- Sitat: ən azı bir sitat, mövcud olmayan id/səhifəyə sitat yoxdur, sitat düzgün səhifəyə işarə edir.

## Qeyd

Nəticə yalnız konfiqurasiya olunmuş modelin balıdır, məhsulun ümumi keyfiyyətinin sübutu deyil. Yoxlamalar evristikadır (yalançı müsbət/mənfi mümkündür); 28 nümunə statistik əhəmiyyət üçün azdır.
