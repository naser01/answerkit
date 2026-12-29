import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   Does this server sell plans?

   One that does (sign-ups are open, or Paddle is set up) has plans with
   prices, a Billing page and Admin → Plans. One that doesn't has the
   same three sets of numbers as limits: Admin → Limits, no price and
   nothing about paying, anywhere. Read on the server only.
   --------------------------------------------------------------- */

export const sellsPlans = () => instance.signUps || Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_CLIENT_TOKEN);

/** The word for a brand's numbers, inside a sentence, and what to do when one is reached. */
export const planWords = () =>
  sellsPlans()
    ? { on: "on your plan", your: "Your plan", noun: "plan", more: (verb: string) => `move to a plan that ${verb} more` }
    : { on: "in your limits", your: "Your limit", noun: "limits", more: () => "ask whoever runs this server for more" };
