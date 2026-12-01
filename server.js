
const express = require("express");
const cors = require("cors");
const puppeteer = require("puppeteer");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 5000;

// Logo file must be in the same folder as server.js
const logoName = "tanushree logo.png";

const possiblePaths = [
  path.join(__dirname, "public", logoName),
  path.join(__dirname, logoName),
];

const logoPath = possiblePaths.find((p) =>
  fs.existsSync(p)
);

console.log("LOGO PATH:", logoPath || "NOT FOUND");

const SUPPLIER_LOGO = logoPath
  ? `data:image/png;base64,${fs.readFileSync(logoPath).toString("base64")}`
  : "";

console.log("LOGO BASE64 LENGTH:", SUPPLIER_LOGO.length);

// UPI QR CODE
const qrPath = path.join(__dirname, "upi-qr.png");

const UPI_QR = fs.existsSync(qrPath)
  ? `data:image/png;base64,${fs.readFileSync(qrPath).toString("base64")}`
  : "";

console.log("UPI QR:", UPI_QR ? "LOADED" : "NOT FOUND");

app.use(cors());
app.use(express.json({ limit: "10mb" }));

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "GST Invoice Generator API is running"
  });
});

const num = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const money = (value) =>
  num(value).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

const safe = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));

function amountInWords(value) {
  const ones = [
    "", "One", "Two", "Three", "Four", "Five",
    "Six", "Seven", "Eight", "Nine", "Ten",
    "Eleven", "Twelve", "Thirteen", "Fourteen",
    "Fifteen", "Sixteen", "Seventeen", "Eighteen",
    "Nineteen"
  ];

  const tens = [
    "", "", "Twenty", "Thirty", "Forty",
    "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"
  ];

  const underThousand = (n) => {
    let out = "";

    if (n >= 100) {
      out += `${ones[Math.floor(n / 100)]} Hundred `;
      n %= 100;
    }

    if (n >= 20) {
      out += `${tens[Math.floor(n / 10)]} `;
      n %= 10;
    }

    if (n > 0) out += `${ones[n]} `;

    return out.trim();
  };

  let n = Math.floor(Math.abs(num(value)) + 0.000001);

  if (!n) return "INR Zero Only";

  const parts = [];

  for (const [divisor, label] of [
    [10000000, "Crore"],
    [100000, "Lakh"],
    [1000, "Thousand"],
    [1, ""]
  ]) {
    if (n >= divisor) {
      const part = Math.floor(n / divisor);

      parts.push(
        `${underThousand(part)}${label ? ` ${label}` : ""}`
      );

      n %= divisor;
    }
  }

  return `INR ${parts.join(" ").trim()} Only`;
}

function buildInvoiceHtml(data) {
  const supplier = data.supplier || {};
  const buyer = data.buyer || {};
  const consignee = data.consignee || {};
  const invoice = data.invoice || {};
  const bank = data.bank || {};
  const balance = data.balance || {};

  // GST type is determined by place of supply.
  const supplierStateCode = String(
    supplier.stateCode || ""
  ).trim();

  const placeOfSupplyCode = String(
    buyer.placeOfSupplyCode ||
    buyer.stateCode ||
    consignee.stateCode ||
    ""
  ).trim();

  const normalizeState = (value) =>
    String(value || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");

  const placeOfSupplyName =
    buyer.placeOfSupply ||
    buyer.state ||
    consignee.state ||
    "";

  const isIntraState =
    supplierStateCode && placeOfSupplyCode
      ? supplierStateCode === placeOfSupplyCode
      : normalizeState(supplier.state) ===
        normalizeState(placeOfSupplyName);

  const items = Array.isArray(data.items) ? data.items : [];
  const charges = Array.isArray(data.charges) ? data.charges : [];

  // PRODUCT CALCULATION
  const products = items
    .filter((x) => String(x.description || "").trim())
    .map((item) => {
      const qty = Math.max(0, num(item.qty));
      const rate = Math.max(0, num(item.rate));

      const discount = Math.min(
        100,
        Math.max(0, num(item.discount))
      );

      const gst = Math.max(0, num(item.gst));

      const gross = qty * rate;
      const taxable = gross - (gross * discount / 100);
      const discountAmount = gross - taxable;
      const tax = taxable * gst / 100;

      return {
        description: item.description,
        hsn: item.hsn,
        qty,
        unit: item.unit,
        rate,
        discount,
        discountAmount,
        gst,
        taxable,
        tax
      };
    });

  // ADDITIONAL CHARGES
  const chargeRows = charges
    .filter((x) => String(x.name || "").trim())
    .map((charge) => {
      const taxable = Math.max(0, num(charge.amount));
      const gst = Math.max(0, num(charge.gst));

      return {
        description: charge.name,
        hsn: charge.hsn,
        qty: 1,
        unit: "",
        rate: taxable,
        discount: 0,
        gst,
        taxable,
        tax: taxable * gst / 100
      };
    });

  const rows = [...products, ...chargeRows];

  // TOTALS
  const productTaxable = products.reduce(
    (sum, row) => sum + row.taxable, 0
  );

  const taxableTotal = rows.reduce(
    (sum, row) => sum + row.taxable, 0
  );

  const totalTax = rows.reduce(
    (sum, row) => sum + row.tax, 0
  );

  // INTRA-STATE: CGST + SGST
  // INTER-STATE: IGST
  const cgst = isIntraState ? totalTax / 2 : 0;
  const sgst = isIntraState ? totalTax / 2 : 0;
  const igst = isIntraState ? 0 : totalTax;

  const rawTotal = taxableTotal + totalTax;
  const grandTotal = Math.round(rawTotal);

  // BALANCE
  const previous = Math.max(0, num(balance.previous));

  const previousType = String(
    balance.previousType || "Dr"
  ).trim().toUpperCase();

  const current = previousType === "CR"
    ? grandTotal - previous
    : grandTotal + previous;

  const currentType = current < 0 ? "Cr" : "Dr";

  // HSN/SAC GROUPING
  const taxGroups = new Map();

  rows.forEach((row) => {
    const key = `${String(row.hsn || "")}__${row.gst}`;

    if (!taxGroups.has(key)) {
      taxGroups.set(key, {
        hsn: row.hsn || "",
        gst: row.gst,
        taxable: 0,
        tax: 0
      });
    }

    const group = taxGroups.get(key);

    group.taxable += row.taxable;
    group.tax += row.tax;
  });

  // HSN TAX ROWS
  const taxRows = [...taxGroups.values()].map((g) =>
    isIntraState ? `
      <tr>
        <td>${safe(g.hsn)}</td>
        <td class="num">${money(g.taxable)}</td>
        <td class="num">${money(g.gst / 2)}%</td>
        <td class="num">${money(g.tax / 2)}</td>
        <td class="num">${money(g.gst / 2)}%</td>
        <td class="num">${money(g.tax / 2)}</td>
        <td class="num">${money(g.tax)}</td>
      </tr>
    ` : `
      <tr>
        <td>${safe(g.hsn)}</td>
        <td class="num">${money(g.taxable)}</td>
        <td class="num">${money(g.gst)}%</td>
        <td class="num">${money(g.tax)}</td>
      </tr>
    `
  ).join("");

  // PRODUCT ROWS
  const productRows = products.map((row, i) => `
    <tr class="product-row">
      <td class="center">${i + 1}</td>
      <td class="desc">${safe(row.description)}</td>
      <td class="center">${safe(row.hsn)}</td>
      <td class="center">
        ${money(row.qty)} ${safe(row.unit)}
      </td>
      <td class="num">${money(row.rate)}</td>
      <td class="center">
        ${money(row.discount)}%<br>
        (${money(row.discountAmount)})
      </td>
      <td class="center">${safe(row.unit)}</td>
      <td class="num">${money(row.taxable)}</td>
    </tr>
  `).join("");

  // CHARGE ROWS
  const chargeHTML = chargeRows.map((row) => `
    <tr class="charge-row">
      <td></td>
      <td class="desc">${safe(row.description)}</td>
      <td class="center">${safe(row.hsn)}</td>
      <td></td>
      <td></td>
      <td></td>
      <td></td>
      <td class="num">${money(row.taxable)}</td>
    </tr>
  `).join("");

  // TAX LINES
  const taxLines = isIntraState ? `
    <tr class="calc-line">
      <td colspan="7" class="right"><b>CGST</b></td>
      <td class="num"><b>${money(cgst)}</b></td>
    </tr>
    <tr class="calc-line">
      <td colspan="7" class="right"><b>SGST</b></td>
      <td class="num"><b>${money(sgst)}</b></td>
    </tr>
  ` : `
    <tr class="calc-line">
      <td colspan="7" class="right"><b>IGST</b></td>
      <td class="num"><b>${money(igst)}</b></td>
    </tr>
  `;

  // MAIN PRODUCT TABLE
  const goodsTable = `
    <table class="goods">
     <colgroup>
  <col style="width:5%">
  <col style="width:32%">
  <col style="width:12%">
  <col style="width:12%">
  <col style="width:10%">
  <col style="width:9%">
  <col style="width:6%">
  <col style="width:14%">
</colgroup>

      <thead>
        <tr>
          <th>Sl<br>No.</th>
          <th>Description of<br>Goods and Services</th>
          <th>HSN/SAC</th>
          <th>Quantity</th>
          <th>Rate</th>
          <th>Discount</th>
          <th>per</th>
          <th>Amount</th>
        </tr>
      </thead>

      <tbody>
        ${productRows}

        <tr class="subtotal">
          <td colspan="7" class="right">
            Taxable Total
          </td>
          <td class="num">
            ${money(productTaxable)}
          </td>
        </tr>

        ${chargeHTML}
        ${taxLines}

        <tr class="grand-row">
          <td colspan="7" class="right">
            <b>Total</b>
          </td>
          <td class="num">
            <b>₹ ${money(grandTotal)}</b>
          </td>
        </tr>
      </tbody>
    </table>
  `;

  // FULL-WIDTH TAX SUMMARY
  const summaryTable = isIntraState ? `
    <table class="tax">
      <colgroup>
        <col style="width:20%">
        <col style="width:16%">
        <col style="width:9%">
        <col style="width:13%">
        <col style="width:9%">
        <col style="width:13%">
        <col style="width:20%">
      </colgroup>

      <thead>
        <tr>
          <th rowspan="2">HSN/SAC</th>
          <th rowspan="2">Taxable<br>Value</th>
          <th colspan="2">CGST</th>
          <th colspan="2">SGST/UTGST</th>
          <th rowspan="2">Total Tax<br>Amount</th>
        </tr>
        <tr>
          <th>Rate</th>
          <th>Amount</th>
          <th>Rate</th>
          <th>Amount</th>
        </tr>
      </thead>

      <tbody>
        ${taxRows}
        <tr class="total-row">
          <td><b>Total</b></td>
          <td class="num"><b>${money(taxableTotal)}</b></td>
          <td></td>
          <td class="num"><b>${money(cgst)}</b></td>
          <td></td>
          <td class="num"><b>${money(sgst)}</b></td>
          <td class="num"><b>${money(totalTax)}</b></td>
        </tr>
      </tbody>
    </table>
  ` : `
    <table class="tax">
      <colgroup>
        <col style="width:25%">
        <col style="width:20%">
        <col style="width:15%">
        <col style="width:40%">
      </colgroup>

      <thead>
        <tr>
          <th>HSN/SAC</th>
          <th>Taxable Value</th>
          <th>IGST Rate</th>
          <th>IGST Amount</th>
        </tr>
      </thead>

      <tbody>
        ${taxRows}
        <tr class="total-row">
          <td><b>Total</b></td>
          <td class="num"><b>${money(taxableTotal)}</b></td>
          <td></td>
          <td class="num"><b>${money(igst)}</b></td>
        </tr>
      </tbody>
    </table>
  `;

  // THREE INVOICE COPIES
  const copy = (copyTitle) => `
    <section class="invoice-page">

      <div class="invoice-heading">
        Tax Invoice
      </div>

      <div class="copy-title">${copyTitle}</div>

      <div class="motto">
        ${safe(supplier.tagline)}
      </div>

      <div class="header">

        <div class="supplier">

          <div class="company-row">

            <img
              class="supplier-logo"
              src="${SUPPLIER_LOGO}"
              alt="Tanusri Enterprise Logo"
            >

            <div class="supplier-details">

              <div class="company-name">
                ${safe(supplier.name)}
              </div>

              <p>${safe(supplier.address)}</p>
              <p>M-${safe(supplier.phone)}</p>
              <p>UDYAM: ${safe(supplier.udyam)}</p>
              <p>GSTIN/UIN: ${safe(supplier.gstin)}</p>

              <p>
                State Name: ${safe(supplier.state)},
                Code: ${safe(supplier.stateCode)}
              </p>

              <p>Contact: ${safe(supplier.phone)}</p>
              <p>E-Mail: ${safe(supplier.email)}</p>

            </div>
          </div>
        </div>

        <div class="invoice-info">

          <div class="info">
            <small>Invoice No.</small>
            <strong>${safe(invoice.number)}</strong>
          </div>

          <div class="info">
            <small>Dated</small>
            <strong>${safe(invoice.date)}</strong>
          </div>

          <div class="info">
            <small>Delivery Note</small>
            <strong>${safe(invoice.deliveryNote)}</strong>
          </div>

          <div class="info">
            <small>Mode/Terms of Payment</small>
            <strong>${safe(invoice.payment)}</strong>
          </div>

          <div class="info">
            <small>Reference No. &amp; Date.</small>
            <strong>${safe(invoice.reference)}</strong>
          </div>

          <div class="info">
            <small>Other References</small>
            <strong>${safe(invoice.otherReferences)}</strong>
          </div>

          <div class="info">
            <small>Buyer's Order No.</small>
            <strong>${safe(invoice.orderNo)}</strong>
          </div>

          <div class="info">
            <small>Dated</small>
            <strong>${safe(invoice.orderDate)}</strong>
          </div>

          <div class="info">
            <small>Dispatch Doc No.</small>
            <strong>${safe(invoice.dispatchNo)}</strong>
          </div>

          <div class="info">
            <small>Delivery Note Date</small>
            <strong>${safe(invoice.deliveryDate)}</strong>
          </div>

          <div class="info">
            <small>Dispatched through</small>
            <strong>${safe(invoice.transport)}</strong>
          </div>

          <div class="info">
            <small>Destination</small>
            <strong>${safe(invoice.destination)}</strong>
          </div>

          <div class="info full">
            <small>Terms of Delivery</small>
            <strong>${safe(invoice.terms)}</strong>
          </div>

        </div>
      </div>

      <div class="parties">

        <div class="party">
          <div class="party-title">
            Consignee (Ship to)
          </div>

          <p class="bold">${safe(consignee.name)}</p>
          <p>${safe(consignee.address)}</p>
          <p>Mob: ${safe(consignee.phone)}</p>
          <p>GSTIN/UIN: ${safe(consignee.gstin)}</p>

          <p>
            State Name: ${safe(consignee.state)},
            Code: ${safe(consignee.stateCode)}
          </p>
        </div>

        <div class="party">
          <div class="party-title">
            Buyer (Bill to)
          </div>

          <p class="bold">${safe(buyer.name)}</p>
          <p>${safe(buyer.address)}</p>
          <p>Mob: ${safe(buyer.phone)}</p>
          <p>GSTIN/UIN: ${safe(buyer.gstin)}</p>

          <p>
            State Name: ${safe(buyer.state)},
            Code: ${safe(buyer.stateCode)}
          </p>

          <p>
            Place of Supply:
            ${safe(buyer.placeOfSupply || buyer.state)}
          </p>
        </div>

      </div>

      ${goodsTable}

      <div class="summary">

        <div>
          <b>Amount Chargeable (in words)</b>
        </div>

        <div class="words">
          ${safe(amountInWords(grandTotal))}
        </div>

        <div class="balance">
          <b>Previous Balance:</b>
          ₹ ${money(previous)} ${safe(balance.previousType || "Dr")}
        </div>

        <div class="balance">
          <b>Current Balance:</b>
          ₹ ${money(Math.abs(current))} ${currentType}
        </div>

      </div>

      <div class="tax-wrap">
        ${summaryTable}
      </div>

      <div class="tax-words">
        <b>Tax Amount (in words):</b>
        ${safe(amountInWords(totalTax))}
      </div>

     <div class="bottom">

  <!-- LEFT: DECLARATION -->
  <div class="declaration">
    <b>Declaration</b>
    <p>${safe(data.declaration)}</p>
  </div>

  <!-- RIGHT: BANK DETAILS + QR -->
  <div class="bank">

    <div class="bank-details">
      <b>Company's Bank Details</b>

      <p>A/c Holder's Name: ${safe(bank.holder)}</p>
      <p>Bank Name: ${safe(bank.name)}</p>
      <p>A/c No.: ${safe(bank.account)}</p>
      <p>Branch &amp; IFSC Code: ${safe(bank.branchIfsc)}</p>
    </div>

    <div class="qr-section">
      <img
        src="${UPI_QR}"
        class="upi-qr"
        alt="UPI QR Code"
      />
      <b>SCAN &amp; PAY</b>
    </div>

  </div>

</div>

      <table class="signature-box">
        <tr>

          <td>
            Customer's Seal and Signature
          </td>

          <td>
            <div class="signatory-row">

              <div>
                <b>${safe(data.prepared || "")}</b>
                <strong>Prepared by</strong>
              </div>

              <div>
                <b>${safe(data.verified || "")}</b>
                <strong>Verified by</strong>
              </div>

              <div>
                <b>for ${safe(supplier.name)}</b>
                <strong>Authorised Signatory</strong>
              </div>

            </div>
          </td>

        </tr>
      </table>

      <div class="footer">
        This is a Computer Generated Invoice
      </div>

    </section>
  `;

  return `<!DOCTYPE html>
  <html>
  <head>
    <meta charset="UTF-8">

    <style>
      * {
        box-sizing: border-box;
      }

      @page {
        size: A4;
        margin: 0;
      }

      html, body {
        margin: 0;
        padding: 0;
        background: #fff;
        color: #000;
        font-family: Arial, Helvetica, sans-serif;
        font-size: 10.5px;
      }

      .invoice-page {
        width: 210mm;
        min-height: 297mm;
        height: auto;
        padding: 10mm 7mm 8mm;
        position: relative;
        overflow: visible;
        page-break-after: always;
        break-after: page;
        background: #fff;
      }

      .invoice-page:last-child {
        page-break-after: auto;
        break-after: auto;
      }

      .invoice-heading {
        text-align: center;
        font-size: 16px;
        font-weight: 700;
        margin-bottom: 3px;
      }

      .copy-title {
        position: absolute;
        right: 7mm;
        top: 10mm;
        font-size: 10.5px;
        font-weight: 700;
        font-style: italic;
      }

      .motto {
        text-align: center;
        font-weight: 700;
        margin: 4px 0;
      }

      .header {
        display: grid;
        grid-template-columns: 55% 45%;
        border: 1px solid #000;
      }

      .supplier {
        padding: 7px;
        border-right: 1px solid #000;
        min-height: 130px;
      }

      .company-row {
        display: flex;
        align-items: flex-start;
        gap: 8px;
      }

      .supplier-logo {
        display: block;
        width: 150px;
        height: 65px;
        object-fit: contain;
        object-position: left center;
        flex-shrink: 0;
        margin: 0 0 6px;
      }

      .supplier-details {
        min-width: 0;
        flex: 1;
      }

      .company-name {
        font-size: 15px;
        font-weight: 700;
        margin-bottom: 4px;
      }

      .supplier p,
      .party p,
      .bank p {
        margin: 3px 0;
        line-height: 1.3;
        font-size: 12px;
      }

      .invoice-info {
        display: grid;
        grid-template-columns: 1fr 1fr;
      }

      .info {
        padding: 4px 5px;
        min-height: 28px;
        border-right: 1px solid #000;
        border-bottom: 1px solid #000;
        overflow-wrap: anywhere;
      }

      .info:nth-child(2n) {
        border-right: 0;
      }

      .info small {
        display: block;
        font-size: 10.5px;
        margin-bottom: 3px;
      }

      .info strong {
        font-size: 10.5px;
        font-weight: 700;
      }

      .info.full {
        grid-column: span 2;
        border-right: 0;
      }

      .parties {
        display: grid;
        grid-template-columns: 55% 45%;
        border-left: 1px solid #000;
        border-right: 1px solid #000;
      }

      .party {
        padding: 6px;
        min-height: 90px;
        border-bottom: 1px solid #000;
        overflow-wrap: anywhere;
      }

      .party:first-child {
        border-right: 1px solid #000;
      }

      .party-title {
        font-weight: 700;
        font-size: 10px;
        margin-bottom: 5px;
      }

      .bold {
        font-weight: 700;
      }

      .center {
        text-align: center;
      }

      .right {
        text-align: right;
      }

     /* Fix large amounts in Amount column */
.goods td.num:last-child {
  text-align: right;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-all;
  font-size: 9px;
  padding: 3px;
  box-sizing: border-box;
}

      /* Compact table: no fixed height */
      .goods {
        width: 100% !important;
        height: auto !important;
        border-collapse: collapse;
        table-layout: fixed;
        border: 1px solid #000;
      }

      .goods th,
      .goods td {
        border-right: 1px solid #000;
        padding: 4px 3px;
        vertical-align: top;
      }

      .goods th {
        font-size: 10.5px;
        text-align: center;
        border-bottom: 1px solid #000;
        font-weight: 700;
      }

      .goods td {
        font-size: 10.5px;
        line-height: 1.25;
      }

      .goods th:last-child,
      .goods td:last-child {
        border-right: 0;
      }

      .goods .product-row td,
      .goods .desc {
        font-weight: 700;
      }

      .goods .charge-row td {
        font-weight: 700;
        font-style: italic;
      }

      .goods .subtotal td,
      .goods .calc-line td,
      .goods .grand-row td {
        font-weight: 700;
      }

      .goods .grand-row td {
        border-top: 1px solid #000;
        vertical-align: bottom;
      }

      .summary {
        border: 1px solid #000;
        border-top: 0;
        padding: 6px;
        min-height: 65px;
        font-size: 10px;
        position: relative;
      }

      .words {
        font-weight: 700;
        margin-top: 5px;
      }

      .balance {
        text-align: right;
        font-weight: 700;
        line-height: 1.35;
      }

      .tax-wrap {
        display: block;
        width: 100%;
        min-width: 100%;
        max-width: 100%;
        margin-top: 5px;
        clear: both;
      }

      .tax {
        width: 100% !important;
        min-width: 100% !important;
        max-width: 100% !important;
        border-collapse: collapse;
        table-layout: fixed;
        border: 1px solid #000;
        margin: 0;
        font-family: Arial, Helvetica, sans-serif;
      }

      .tax th,
      .tax td {
        padding: 2px 3px;
        border-right: 1px solid #999;
        font-size: 9.5px;
        line-height: 1.2;
        vertical-align: middle;
        overflow-wrap: anywhere;
      }

      .tax th {
        text-align: center;
        font-weight: 400;
      }

      .tax td {
        text-align: right;
        font-weight: 400;
      }

      .tax th:first-child,
      .tax td:first-child {
        text-align: left;
      }

      .tax thead tr:first-child th {
        border-bottom: 1px solid #999;
      }

      .tax thead tr:last-child th {
        border-bottom: 1px solid #000;
      }

      .tax th:last-child,
      .tax td:last-child {
        border-right: 0;
      }

      .tax .total-row td {
        border-top: 1px solid #000;
        font-weight: 700;
      }

      .tax-words {
        border: 1px solid #000;
        border-top: 0;
        min-height: 34px;
        padding: 7px;
        font-size: 10px;
      }

   .bottom {
  display: grid;
  grid-template-columns: 50% 50%;
  width: 100%;
  border: 1px solid #000;
  margin-top: 6px;
  min-height: 90px;
}

.declaration {
  padding: 7px;
  font-size: 10px;
  border-right: 1px solid #000;
  min-width: 0;
}

.declaration p {
  margin: 4px 0;
  line-height: 1.4;
}

.bank {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 7px;
  min-width: 0;
}

.bank-details {
  flex: 1;
  min-width: 0;
}

.bank-details p {
  display: block;
  margin: 3px 0;
  font-size: 9.5px;
  line-height: 1.3;
}

.qr-section {
  width: 54px;
  flex: 0 0 54px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;

}

.upi-qr {
  width: 65px;
  height: 65px;
  object-fit: contain;
}

.qr-section b {
  display: block;
  font-size: 6px;
  margin-top: 2px;
  white-space: nowrap;
}
      .signature-box {
        width: 100%;
        border: 1px solid #000;
        border-collapse: collapse;
        table-layout: fixed;
        page-break-inside: avoid;
        break-inside: avoid;
        font-family: Arial, Helvetica, sans-serif;
      }

      .signature-box td {
        width: 50%;
        height: 70px;
        padding: 7px;
        border: 1px solid #000;
        vertical-align: bottom;
      }

      .signature-box td:first-child {
        vertical-align: top;
        font-size: 10px;
      }

      .signatory-row {
        display: grid;
        grid-template-columns: 1fr 1fr 1fr;
        gap: 5px;
        width: 100%;
        align-items: end;
        text-align: center;
      }

      .signatory-row b {
        display: block;
        font-size: 12px;
        font-weight: 700;
        margin-bottom: 5px;
      }

      .signatory-row strong {
        display: block;
        font-size: 10px;
        font-weight: 700;
      }

      .footer {
        text-align: center;
        margin-top: 5px;
        font-size: 9.5px;
      }
    </style>
  </head>

  <body>
    ${copy("(ORIGINAL FOR RECIPIENT)")}
    ${copy("(DUPLICATE FOR TRANSPORTER)")}
    ${copy("(TRIPLICATE COPY)")}
  </body>
  </html>`;
}

// PDF GENERATION ROUTE
app.post("/generate-pdf", async (req, res) => {
  let browser;

  try {
    const data = req.body;

    if (
      !data ||
      typeof data !== "object" ||
      !Array.isArray(data.items)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid invoice data. Expected an items array."
      });
    }

    const html = buildInvoiceHtml(data);

    browser = await puppeteer.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage"
      ]
    });

    // Create a new browser page
    const page = await browser.newPage();

    // Load invoice HTML
    await page.setContent(html, {
      waitUntil: "load",
      timeout: 60000
    });

    // Wait for fonts
    await page.evaluate(() =>
      document.fonts.ready.then(() => true)
    );

    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      margin: {
        top: 0,
        right: 0,
        bottom: 0,
        left: 0
      }
    });

    await browser.close();
    browser = null;

    const invoiceNo = String(
      data.invoice?.number || "GST"
    ).replace(/[^a-zA-Z0-9_-]/g, "_");

    res.setHeader("Content-Type", "application/pdf");

    res.setHeader(
      "Content-Disposition",
      `attachment; filename="Invoice-${invoiceNo}.pdf"`
    );

    return res.send(pdf);

  } catch (error) {
    console.error("PDF Generation Error:", error);

    if (browser) {
      await browser.close().catch(() => {});
    }

    return res.status(500).json({
      success: false,
      message: "PDF generation failed",
      error: error.message
    });
  }
});

app.listen(PORT, () => {
  console.log(`GST Invoice Server running on port ${PORT}`);
});
