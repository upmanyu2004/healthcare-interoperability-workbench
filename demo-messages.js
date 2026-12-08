// Inline synthetic fixtures are bundled with the Express function on Vercel.
// Matching .hl7 files remain in input/ for local upload and CLI demonstrations.
module.exports = {
  adt: {
    filename: "adt-a01-demo.hl7",
    message: String.raw`MSH|^~\&|CITY_HOSP|CITY_HOSP|FHIR_APP|LOCAL|20261208090000+0530||ADT^A01|ADMIT001|P|2.5.1
PID|1||DEMO-MRN-1001^^^CITY_HOSP^MR||Sample^Aarav||19980412|M|||12 Park Street^^Agra^UP^282001^IN
PV1|1|I|WARD1^ROOM12^BED2^CITY_HOSP||||||||||||||||VISIT-DEMO-1001^^^CITY_HOSP^VN`
  },
  oru: {
    filename: "lab-result.hl7",
    message: String.raw`MSH|^~\&|CITY_LAB|CITY_HOSP|FHIR_APP|CITY_HOSP|20261208093000+0530||ORU^R01|LABMSG0001|P|2.5.1
PID|1||MRN12345^^^CITY_HOSP^MR||Sharma^Rahul||20010515|M
OBR|1|ORDER123^^^CITY_HOSP|FILL123^^^CITY_LAB|CBC^Complete Blood Count^L|||20261208090000+0530|||||||||||||||20261208093000+0530||LAB|F
OBX|1|NM|718-7^Hemoglobin [Mass/volume] in Blood^LN||13.5|g/dL^grams per deciliter^UCUM|12.0-16.0|N|||F|||20261208091500+0530
OBX|2|NM|2345-7^Glucose [Mass/volume] in Serum or Plasma^LN||96|mg/dL^milligrams per deciliter^UCUM|70-99|N|||F|||20261208091500+0530`
  }
};
