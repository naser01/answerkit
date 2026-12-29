-- Pro no longer comes with a monthly call: its words on the pricing page and at sign-up say what it does come with.
update public.billing_plans set updated_at = now(),
  summary = 'For several sites or countries: 150 questions across up to 3 sites, in 5 countries and languages.'
  where key = 'pro';
