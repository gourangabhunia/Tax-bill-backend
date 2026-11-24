
const express = require("express");
const cors = require("cors");
const puppeteer = require("puppeteer");
const path = require("path");
const { pathToFileURL } = require("url");

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json({ limit: "10mb" }));

// Template location
const templatePath = path.join(
  __dirname,
  "templates",
  "invoice.html"
);

// Health check
app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "GST Invoice Generator API is running"
  });
});

// Generate PDF
app.post("/generate-pdf", async (req, res) => {
  let browser;

  try {
    const invoiceData = req.body;

    if (!invoiceData || typeof invoiceData !== "object") {
      return res.status(400).json({
        success: false,
        message: "Invalid invoice data"
      });
    }

    if (!Array.isArray(invoiceData.items)) {
      return res.status(400).json({
        success: false,
        message: "Invoice items must be an array"
      });
    }

    // Check template exists
    const fs = require("fs");

    if (!fs.existsSync(templatePath)) {
      return res.status(500).json({
        success: false,
        message: "Invoice template not found"
      });
    }

    // Launch Puppeteer
    browser = await puppeteer.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage"
      ]
    });

    const page = await browser.newPage();

    // Set page viewport
    await page.setViewport({
      width: 1200,
      height: 1600,
      deviceScaleFactor: 1
    });

    // Pass invoice data before template JavaScript runs
    await page.evaluateOnNewDocument((data) => {
      window.INVOICE_DATA = data;
    }, invoiceData);

    // Load invoice HTML
    await page.goto(
      pathToFileURL(templatePath).href,
      {
        waitUntil: "networkidle0",
        timeout: 60000
      }
    );

    // Wait until invoice is rendered
    await page.waitForFunction(() => {
      const container = document.getElementById(
        "invoice-container"
      );

     return (
  container &&
  container.children.length === 3 &&
  container.innerText.trim().length > 0
);
    }, { timeout: 30000 });

    // Wait for images to load
    await page.evaluate(async () => {
      const images = Array.from(document.images);

      await Promise.all(
        images.map((img) => {
          if (img.complete) {
            return Promise.resolve();
          }

          return new Promise((resolve) => {
            img.onload = resolve;
            img.onerror = resolve;
          });
        })
      );

      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
    });

    // Generate PDF
    const pdfBuffer = await page.pdf({
      format: "Letter",

      printBackground: true,

      preferCSSPageSize: true,

      displayHeaderFooter: false,

      // CSS @page margins will control the page.
      // Do not force a fixed page height here.
      margin: {
        top: "0",
        right: "0",
        bottom: "0",
        left: "0"
      }
    });

    await browser.close();
    browser = null;

    // Send PDF to frontend
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="GST-Invoice.pdf"',
      "Content-Length": pdfBuffer.length
    });

    return res.status(200).send(pdfBuffer);

  } catch (error) {
    console.error("PDF Generation Error:", error);

    if (browser) {
      await browser.close().catch(() => {});
    }

    return res.status(500).json({
      success: false,
      message: "Failed to generate invoice PDF",
      error: error.message
    });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`GST Invoice Server running on port ${PORT}`);
});
