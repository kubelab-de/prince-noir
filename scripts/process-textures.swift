import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

func loadRGBA(_ path: String) -> (width: Int, height: Int, data: [UInt8])? {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
    let w = cg.width
    let h = cg.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let cs = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: &buf, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
        space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return nil }
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
    return (w, h, buf)
}

func savePNG(_ path: String, width: Int, height: Int, straightRGBA: [UInt8]) {
    var premul = [UInt8](repeating: 0, count: width * height * 4)
    for i in 0..<(width * height) {
        let p = i * 4
        let a = Int(straightRGBA[p + 3])
        premul[p] = UInt8((Int(straightRGBA[p]) * a) / 255)
        premul[p + 1] = UInt8((Int(straightRGBA[p + 1]) * a) / 255)
        premul[p + 2] = UInt8((Int(straightRGBA[p + 2]) * a) / 255)
        premul[p + 3] = UInt8(a)
    }
    let cs = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: &premul, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ), let cg = ctx.makeImage() else {
        print("ERROR: Failed to create CGImage for \(path)")
        return
    }
    let url = URL(fileURLWithPath: path)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        print("ERROR: Failed to create PNG dest for \(path)")
        return
    }
    CGImageDestinationAddImage(dest, cg, nil)
    if CGImageDestinationFinalize(dest) {
        print("OK: Saved \(path) (\(width)x\(height))")
    }
}

// 1. Chroma-key GREEN (#00FF00) on cockpit-gsxr-raw.jpg
if let img = loadRGBA("public/textures/cockpit-gsxr-raw.jpg") {
    let w = img.width, h = img.height
    var out = [UInt8](repeating: 0, count: w * h * 4)
    for i in 0..<(w * h) {
        let p = i * 4
        let r = Double(img.data[p]) / 255.0
        let g = Double(img.data[p + 1]) / 255.0
        let b = Double(img.data[p + 2]) / 255.0

        let rbMax = max(r, b)
        let greenness = g - rbMax

        var alpha = 1.0
        if greenness > 0.22 && g > 0.30 {
            alpha = 0.0
        } else if greenness > 0.05 {
            alpha = 1.0 - (greenness - 0.05) / 0.17
        }
        alpha = max(0.0, min(1.0, alpha))

        let despilledG = min(g, rbMax + 0.02)
        out[p] = UInt8(max(0, min(255, Int(r * 255.0))))
        out[p + 1] = UInt8(max(0, min(255, Int(despilledG * 255.0))))
        out[p + 2] = UInt8(max(0, min(255, Int(b * 255.0))))
        out[p + 3] = UInt8(max(0, min(255, Int(alpha * 255.0))))
    }
    savePNG("public/textures/cockpit-gsxr.png", width: w, height: h, straightRGBA: out)
}

// 2. Chroma-key MAGENTA (#FF00FF) on tree-paris-raw.jpg
if let img = loadRGBA("public/textures/tree-paris-raw.jpg") {
    let w = img.width, h = img.height
    var out = [UInt8](repeating: 0, count: w * h * 4)
    for i in 0..<(w * h) {
        let p = i * 4
        let r = Double(img.data[p]) / 255.0
        let g = Double(img.data[p + 1]) / 255.0
        let b = Double(img.data[p + 2]) / 255.0

        let rbMin = min(r, b)
        let magentaness = rbMin - g

        var alpha = 1.0
        if magentaness > 0.20 && rbMin > 0.40 {
            alpha = 0.0
        } else if magentaness > 0.03 {
            alpha = 1.0 - (magentaness - 0.03) / 0.17
        }
        alpha = max(0.0, min(1.0, alpha))

        var rr = r
        var bb = b
        if magentaness > 0.0 {
            let spill = min(1.0, magentaness * 2.5)
            rr = r * (1.0 - spill * 0.5) + g * (spill * 0.35)
            bb = min(b, g * 0.8 + 0.04)
        }

        out[p] = UInt8(max(0, min(255, Int(rr * 255.0))))
        out[p + 1] = UInt8(max(0, min(255, Int(g * 255.0))))
        out[p + 2] = UInt8(max(0, min(255, Int(bb * 255.0))))
        out[p + 3] = UInt8(max(0, min(255, Int(alpha * 255.0))))
    }
    savePNG("public/textures/tree-paris.png", width: w, height: h, straightRGBA: out)
}

// 3. Stitch 70 Esri World Imagery Paris orthophoto tiles into one crisp public/data/paris-ortho.jpg!
struct OrthoManifest: Decodable {
    let zoom: Int
    let xMin: Int
    let xMax: Int
    let yMin: Int
    let yMax: Int
    let cols: Int
    let rows: Int
}

if let mData = try? Data(contentsOf: URL(fileURLWithPath: "public/data/ortho-manifest.json")),
   let manifest = try? JSONDecoder().decode(OrthoManifest.self, from: mData) {
    let W = manifest.cols * 256
    let H = manifest.rows * 256
    let cs = CGColorSpaceCreateDeviceRGB()
    if let ctx = CGContext(
        data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W * 4,
        space: cs, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) {
        for ty in manifest.yMin...manifest.yMax {
            for tx in manifest.xMin...manifest.xMax {
                let path = "public/data/ortho/\(manifest.zoom)_\(tx)_\(ty).jpg"
                let url = URL(fileURLWithPath: path)
                if let src = CGImageSourceCreateWithURL(url as CFURL, nil),
                   let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) {
                    let px = (tx - manifest.xMin) * 256
                    // CGContext origin is bottom-left; tile yMin is NORTH (top of image!)
                    let py = (manifest.yMax - ty) * 256
                    ctx.draw(cg, in: CGRect(x: px, y: py, width: 256, height: 256))
                }
            }
        }
        if let stitched = ctx.makeImage() {
            let outURL = URL(fileURLWithPath: "public/data/paris-ortho.jpg")
            if let dest = CGImageDestinationCreateWithURL(outURL as CFURL, UTType.jpeg.identifier as CFString, 1, nil) {
                let opts = [kCGImageDestinationLossyCompressionQuality: 0.86] as CFDictionary
                CGImageDestinationAddImage(dest, stitched, opts)
                if CGImageDestinationFinalize(dest) {
                    print("OK: Stitched real Paris satellite orthoimage public/data/paris-ortho.jpg (\(W)x\(H))")
                }
            }
        }
    }
}
