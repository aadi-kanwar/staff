/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as access from "../access.js";
import type * as adjustments from "../adjustments.js";
import type * as admins from "../admins.js";
import type * as attendance from "../attendance.js";
import type * as auth from "../auth.js";
import type * as authLimits from "../authLimits.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as http from "../http.js";
import type * as lib_accounts from "../lib/accounts.js";
import type * as lib_adminViews from "../lib/adminViews.js";
import type * as lib_audit from "../lib/audit.js";
import type * as lib_companyCalendar from "../lib/companyCalendar.js";
import type * as lib_csv from "../lib/csv.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_functions from "../lib/functions.js";
import type * as lib_hubSync from "../lib/hubSync.js";
import type * as lib_inputRules from "../lib/inputRules.js";
import type * as lib_loginLength from "../lib/loginLength.js";
import type * as lib_money from "../lib/money.js";
import type * as lib_moneyGuard from "../lib/moneyGuard.js";
import type * as lib_notificationText from "../lib/notificationText.js";
import type * as lib_payout from "../lib/payout.js";
import type * as lib_payroll from "../lib/payroll.js";
import type * as lib_settlement from "../lib/settlement.js";
import type * as lib_ssoTicket from "../lib/ssoTicket.js";
import type * as lib_staffData from "../lib/staffData.js";
import type * as lib_time from "../lib/time.js";
import type * as lib_validators from "../lib/validators.js";
import type * as marking from "../marking.js";
import type * as migrations from "../migrations.js";
import type * as notifications from "../notifications.js";
import type * as organization from "../organization.js";
import type * as pastRecords from "../pastRecords.js";
import type * as paydays from "../paydays.js";
import type * as payments from "../payments.js";
import type * as payoutRequests from "../payoutRequests.js";
import type * as people from "../people.js";
import type * as push from "../push.js";
import type * as reports from "../reports.js";
import type * as rollingReserve from "../rollingReserve.js";
import type * as seed from "../seed.js";
import type * as setup from "../setup.js";
import type * as sso from "../sso.js";
import type * as ssoNode from "../ssoNode.js";
import type * as staff from "../staff.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  access: typeof access;
  adjustments: typeof adjustments;
  admins: typeof admins;
  attendance: typeof attendance;
  auth: typeof auth;
  authLimits: typeof authLimits;
  crons: typeof crons;
  dashboard: typeof dashboard;
  http: typeof http;
  "lib/accounts": typeof lib_accounts;
  "lib/adminViews": typeof lib_adminViews;
  "lib/audit": typeof lib_audit;
  "lib/companyCalendar": typeof lib_companyCalendar;
  "lib/csv": typeof lib_csv;
  "lib/errors": typeof lib_errors;
  "lib/functions": typeof lib_functions;
  "lib/hubSync": typeof lib_hubSync;
  "lib/inputRules": typeof lib_inputRules;
  "lib/loginLength": typeof lib_loginLength;
  "lib/money": typeof lib_money;
  "lib/moneyGuard": typeof lib_moneyGuard;
  "lib/notificationText": typeof lib_notificationText;
  "lib/payout": typeof lib_payout;
  "lib/payroll": typeof lib_payroll;
  "lib/settlement": typeof lib_settlement;
  "lib/ssoTicket": typeof lib_ssoTicket;
  "lib/staffData": typeof lib_staffData;
  "lib/time": typeof lib_time;
  "lib/validators": typeof lib_validators;
  marking: typeof marking;
  migrations: typeof migrations;
  notifications: typeof notifications;
  organization: typeof organization;
  pastRecords: typeof pastRecords;
  paydays: typeof paydays;
  payments: typeof payments;
  payoutRequests: typeof payoutRequests;
  people: typeof people;
  push: typeof push;
  reports: typeof reports;
  rollingReserve: typeof rollingReserve;
  seed: typeof seed;
  setup: typeof setup;
  sso: typeof sso;
  ssoNode: typeof ssoNode;
  staff: typeof staff;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
